import { describe, expect, it } from "vitest";
import { execute } from "../src/abilities.js";
import type { Effect } from "../src/abilities.js";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, buff, createToken, kill, modifyMight, returnToHand, seq, stun } from "../src/builders.js";
import type { TargetFilter } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import { characteristicsOf, mightOf } from "../src/layers.js";
import { openShowdown, stagedBattlefields } from "../src/showdown.js";
import type { CardInstance, GameState, Location, PlayerState } from "../src/state.js";
import { skywardStrike } from "../src/decks/calm-unl.js";
import { dianaLunari, hweiBroodingPainter, ravenbloomStudent, rideTheWind, scornOfTheMoon, thousandTailedWatcher } from "../src/decks/diana.js";
import { battleMistress, bladeDancer, bloodharborRipper, chemBaroness } from "../src/decks/legends.js";
import { vilemawsLair } from "../src/decks/neutral.js";
import { tokenCard } from "../src/tokens.js";
import { mirrorImage } from "../src/decks/leblanc.js";
import { charm, masterYiTempered } from "../src/decks/masteryi.js";
import { fallingStar } from "../src/decks/akali.js";
import { smokeScreen } from "../src/decks/mind-ogn.js";
import { defy } from "../src/decks/vex.js";
import { emperorsDais, noxusHopeful, punchFirst, thrillOfTheHunt } from "../src/decks/rengar.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

/**
 * Engine issues found in real matches, each reproduced through real actions.
 * The rule each one turns on is quoted beside its tests.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { fury: 9, chaos: 9, body: 9, mind: 9, calm: 9, order: 9 }, universalPower: 9 });

interface Run {
  state: GameState;
  events: GameEvent[];
}

function take(run: Run, action: Action): Run {
  const result = applyAction(run.state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: [...run.events, ...result.events] };
}

const start = (state: GameState): Run => ({ state, events: [] });

/**
 * Passes priority until the chain is empty, answering any decision with the
 * first legal answer that `answers` names (or the first offered). Stops at an
 * open showdown rather than passing through it.
 */
function resolve(from: Run, answers: string[] = []): Run {
  let run = from;
  for (let guard = 0; guard < 60; guard += 1) {
    const state = run.state;
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = options.find((a) => a.type === "decide" && answers.includes(a.targets?.[0] ?? "")) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    }
    if (next === undefined) break;
    run = take(run, next);
  }
  return run;
}

const types = (run: Run) => run.events.map((event) => event.type);

describe("1. a unit an effect plays onto an enemy-held battlefield contests it (R190.3.a.1)", () => {
  const hopeful: CardInstance = { ...noxusHopeful, id: "hopeful" };
  const thrill: CardInstance = { ...thrillOfTheHunt, id: "thrill" };

  it("Thrill of the Hunt onto a battlefield an enemy unit holds opens a combat there", () => {
    const state = makeState({
      p1: { hand: ["thrill"], runePool: RICH },
      cards: [thrill, hopeful, unit("guard", { might: 2 })],
      permanents: [
        { cardId: "hopeful" },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    const done = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "thrill", targets: ["hopeful", "bf-north"] }));
    expect(done.state.permanents.hopeful?.location).toEqual(NORTH);
    expect(types(done)).toContain("combatOpened");
    expect(done.state.showdown).toMatchObject({ battlefieldId: "bf-north", attacker: "p1", combat: true });
  });

  it("onto an empty battlefield nobody controls, it opens a showdown", () => {
    const state = makeState({
      p1: { hand: ["thrill"], runePool: RICH },
      cards: [thrill, hopeful],
      permanents: [{ cardId: "hopeful" }],
      battlefields: ["bf-north"],
    });
    const done = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "thrill", targets: ["hopeful", "bf-north"] }));
    expect(types(done)).toContain("showdownOpened");
    expect(done.state.showdown).toMatchObject({ battlefieldId: "bf-north", attacker: "p1" });
  });

  it("onto a battlefield its controller already controls, nothing is contested", () => {
    const state = makeState({
      p1: { hand: ["thrill"], runePool: RICH },
      cards: [thrill, hopeful, unit("friend")],
      permanents: [{ cardId: "hopeful" }, { cardId: "friend", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const done = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "thrill", targets: ["hopeful", "bf-north"] }));
    expect(done.state.battlefields["bf-north"]?.contestedBy).toBeNull();
    expect(done.state.showdown).toBeNull();
  });
});

describe("1b. the other effect arrivals", () => {
  const thrill: CardInstance = { ...thrillOfTheHunt, id: "thrill" };
  const hopeful: CardInstance = { ...noxusHopeful, id: "hopeful" };

  it("a unit token played to a battlefield its controller does not control contests it", () => {
    const state = makeState({
      cards: [unit("src"), unit("guard", { might: 2 })],
      permanents: [{ cardId: "src" }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const made = execute(state, createToken("recruit", 1, { to: "eventLocation" }), {
      controller: "p1",
      sourceId: "src",
      targets: [],
      eventLocation: NORTH,
    });
    expect(made.state.battlefields["bf-north"]?.contestedBy).toBe("p1");
    // R323.8 / R323.9: the cleanup stages it, and it is a combat.
    expect(stagedBattlefields(made.state)).toEqual(["bf-north"]);
    const opened = openShowdown(made.state, "bf-north");
    expect(opened.events.map((e) => e.type)).toContain("combatOpened");
  });

  it("a token played to a battlefield already contested by someone else leaves that status alone", () => {
    const base = makeState({
      cards: [unit("src"), unit("raider")],
      permanents: [{ cardId: "src" }, { cardId: "raider", controller: "p2", location: NORTH }],
      battlefields: ["bf-north"],
    });
    const state: GameState = { ...base, battlefields: { "bf-north": { cardId: "bf-north", controller: null, contestedBy: "p2" } } };
    const made = execute(state, createToken("recruit", 1, { to: "eventLocation" }), { controller: "p1", sourceId: "src", targets: [], eventLocation: NORTH });
    expect(made.state.battlefields["bf-north"]?.contestedBy).toBe("p2");
  });

  it("played in reaction during a showdown elsewhere, its own combat opens once that one closes (R323.13)", () => {
    const base = makeState({
      p1: { hand: ["thrill"], runePool: RICH },
      cards: [thrill, hopeful, unit("scout"), unit("guard", { might: 2 })],
      permanents: [
        { cardId: "hopeful" },
        { cardId: "scout" },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    let run = take(start(base), { type: "standardMove", playerId: "p1", cardId: "scout", destination: { kind: "battlefield", id: "bf-south" } });
    expect(run.state.showdown?.battlefieldId).toBe("bf-south");
    run = resolve(take(run, { type: "playSpell", playerId: "p1", cardId: "thrill", targets: ["hopeful", "bf-north"] }));
    // Still the first showdown: R344 opens the next one from a Neutral Open State.
    expect(run.state.showdown?.battlefieldId).toBe("bf-south");
    expect(run.state.battlefields["bf-north"]?.contestedBy).toBe("p1");
    for (let guard = 0; guard < 4 && run.state.showdown?.battlefieldId === "bf-south"; guard += 1) {
      run = take(run, { type: "passFocus", playerId: run.state.showdown!.focus });
    }
    expect(run.state.showdown).toMatchObject({ battlefieldId: "bf-north", attacker: "p1", combat: true });
  });
});

describe("2. a permanent that leaves the board is a new object when it returns (R124, R124.1)", () => {
  const hopeful: CardInstance = { ...noxusHopeful, id: "hopeful" };
  const punch: CardInstance = { ...punchFirst, id: "punch" };
  const thrill: CardInstance = { ...thrillOfTheHunt, id: "thrill" };
  const spell = (id: string, effect: Effect, filters: TargetFilter[], keywords: CardInstance["keywords"] = []): CardInstance => ({
    ...unit(id, { type: "spell", keywords }),
    abilities: [{ ...activated([], effect, keywords.includes("reaction") ? "reaction" : "default"), ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
  });
  const bounce = spell("bounce", returnToHand(0), [{ type: "unit" }]);
  const exile = spell("exile", { op: "banish", targetIndex: 0 }, [{ type: "unit" }]);
  const slay = spell("slay", kill(0), [{ type: "unit" }]);
  const raise = spell("raise", { op: "playFromTrash", ignore: "all", toBase: true }, []);
  const ward = spell(
    "ward",
    seq({ op: "grantKeywordFor", targetIndex: 0, keyword: "tank", duration: "thisTurn" }, buff(0), stun(0)),
    [{ type: "unit" }],
  );

  const pumped = (extra: CardInstance[], hand: string[]): Run => {
    const state = makeState({
      p1: { hand: ["punch", ...hand], runePool: RICH },
      cards: [hopeful, punch, ...extra],
      permanents: [{ cardId: "hopeful" }],
      battlefields: [["bf-north", "p1"]],
    });
    const run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "punch", targets: ["hopeful"] }));
    expect(mightOf(run.state, "hopeful")).toBe(9);
    return run;
  };
  const cast = (run: Run, cardId: string, targets: string[] = []) =>
    resolve(take(run, { type: "playSpell", playerId: "p1", cardId, targets }), ["hopeful"]);

  it("returned to hand and played again the same turn, Punch First's +5 is gone", () => {
    let run = cast(pumped([bounce], ["bounce"]), "bounce", ["hopeful"]);
    expect(run.state.players.p1?.hand).toContain("hopeful");
    expect(run.state.modifiers.filter((m) => m.targetId === "hopeful")).toEqual([]);
    run = resolve(take(run, { type: "playUnitFromHand", playerId: "p1", cardId: "hopeful", destination: { kind: "base", player: "p1" } }));
    expect(run.state.permanents.hopeful).toBeDefined();
    expect(mightOf(run.state, "hopeful")).toBe(4);
  });

  it("killed and played back from the trash, it is 4 Might again", () => {
    let run = cast(pumped([slay, raise], ["slay", "raise"]), "slay", ["hopeful"]);
    expect(run.state.players.p1?.trash).toContain("hopeful");
    run = cast(run, "raise");
    expect(run.state.permanents.hopeful).toBeDefined();
    expect(mightOf(run.state, "hopeful")).toBe(4);
  });

  it("banished, nothing stays tracked on it", () => {
    const run = cast(pumped([exile], ["exile"]), "exile", ["hopeful"]);
    expect(run.state.players.p1?.banished).toContain("hopeful");
    expect(run.state.modifiers.filter((m) => m.targetId === "hopeful")).toEqual([]);
  });

  it("Thrill of the Hunt's banish-and-play brings back a new object: no +5, keyword, buff, stun or damage", () => {
    let run = cast(pumped([thrill, ward], ["thrill", "ward"]), "ward", ["hopeful"]);
    run = { ...run, state: { ...run.state, permanents: { ...run.state.permanents, hopeful: { ...run.state.permanents.hopeful!, damage: 2 } } } };
    expect(run.state.permanents.hopeful).toMatchObject({ buffed: true, stunned: true, damage: 2 });
    expect(characteristicsOf(run.state, "hopeful").keywords).toContain("tank");
    run = cast(run, "thrill", ["hopeful", "bf-north"]);
    const back = run.state.permanents.hopeful!;
    expect(back.location).toEqual(NORTH);
    expect(back.damage).toBe(0);
    expect(back.buffed).toBeUndefined();
    expect(back.stunned).toBeUndefined();
    expect(characteristicsOf(run.state, "hopeful").keywords).not.toContain("tank");
    expect(mightOf(run.state, "hopeful")).toBe(4);
  });

  it("R719.5: Equipment attached to it detaches when it is banished and replayed", () => {
    const blade: CardInstance = { ...unit("blade", { type: "gear" }) };
    const base = pumped([thrill, blade], ["thrill"]);
    const armed: Run = {
      ...base,
      state: {
        ...base.state,
        permanents: {
          ...base.state.permanents,
          blade: { cardId: "blade", controller: "p1", exhausted: false, damage: 0, location: { kind: "base", player: "p1" }, attachedTo: "hopeful" },
        },
      },
    };
    const run = cast(armed, "thrill", ["hopeful", "bf-north"]);
    expect(run.state.permanents.blade?.attachedTo).toBeUndefined();
    expect(run.state.permanents.blade?.location).toEqual({ kind: "base", player: "p1" });
  });

  it("a once-each-turn trigger starts again on the new object (R383.3.e)", () => {
    const watcher: CardInstance = unit("watcher", {
      might: 2,
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "spellPlayed", subject: "friendly" },
          oncePerTurn: true,
          targetsSource: true,
          effect: modifyMight(1, "thisTurn"),
        },
      ],
    });
    const filler = (id: string) => spell(id, seq(), []);
    const state = makeState({
      p1: { hand: ["f1", "f2", "bounce", "f3"], runePool: RICH },
      cards: [watcher, filler("f1"), filler("f2"), filler("f3"), bounce],
      permanents: [{ cardId: "watcher" }],
    });
    let run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "f1" }));
    run = resolve(take(run, { type: "playSpell", playerId: "p1", cardId: "f2" }));
    expect(mightOf(run.state, "watcher")).toBe(3);
    run = resolve(take(run, { type: "playSpell", playerId: "p1", cardId: "bounce", targets: ["watcher"] }));
    run = resolve(take(run, { type: "playUnitFromHand", playerId: "p1", cardId: "watcher", destination: { kind: "base", player: "p1" } }));
    expect(mightOf(run.state, "watcher")).toBe(2);
    run = resolve(take(run, { type: "playSpell", playerId: "p1", cardId: "f3" }));
    expect(mightOf(run.state, "watcher")).toBe(3);
  });

  it("R359.3.e.4: a spell on the chain that chose it loses the choice when it leaves and comes back", () => {
    const state = makeState({
      p1: { hand: ["punch", "thrill"], runePool: RICH },
      cards: [hopeful, punch, thrill],
      permanents: [{ cardId: "hopeful" }],
      battlefields: [["bf-north", "p1"]],
    });
    // Punch First goes on the chain, and Thrill of the Hunt answers it.
    let run = take(start(state), { type: "playSpell", playerId: "p1", cardId: "punch", targets: ["hopeful"] });
    run = take(run, { type: "playSpell", playerId: "p1", cardId: "thrill", targets: ["hopeful", "bf-north"] });
    run = resolve(run);
    expect(run.state.chain).toEqual([]);
    expect(run.state.permanents.hopeful?.location).toEqual(NORTH);
    expect(mightOf(run.state, "hopeful")).toBe(4);
  });
});

describe("3. a debuff with a floor never raises Might (R477.3.b)", () => {
  it("Thousand-Tailed Watcher: a 0 [M] unit stays at 0, a 2 [M] unit goes to 1, a 7 [M] unit to 4", () => {
    const watcher: CardInstance = { ...thousandTailedWatcher, id: "ttw" };
    const state = makeState({
      p1: { hand: ["ttw"], runePool: RICH },
      cards: [watcher, unit("zero", { might: 0 }), unit("two", { might: 2 }), unit("seven", { might: 7 }), unit("mine", { might: 0 })],
      permanents: [
        { cardId: "zero", controller: "p2" },
        { cardId: "two", controller: "p2" },
        { cardId: "seven", controller: "p2" },
        { cardId: "mine" },
      ],
    });
    const run = resolve(take(start(state), { type: "playUnitFromHand", playerId: "p1", cardId: "ttw", destination: { kind: "base", player: "p1" } }), ["skip"]);
    expect(run.state.permanents.ttw).toBeDefined();
    expect(mightOf(run.state, "zero")).toBe(0);
    expect(mightOf(run.state, "two")).toBe(1);
    expect(mightOf(run.state, "seven")).toBe(4);
    expect(mightOf(run.state, "mine")).toBe(0);
    expect(run.events.some((e) => e.type === "mightModified" && e.cardId === "zero")).toBe(false);
  });

  it("Smoke Screen (-4, minimum 1): the same rule for a chosen unit", () => {
    const smoke: CardInstance = { ...smokeScreen, id: "smoke" };
    for (const [might, expected] of [[0, 0], [1, 1], [3, 1], [9, 5]] as const) {
      const state = makeState({
        p1: { hand: ["smoke"], runePool: RICH },
        cards: [smoke, unit("foe", { might })],
        permanents: [{ cardId: "foe", controller: "p2" }],
      });
      const run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "smoke", targets: ["foe"] }));
      expect(mightOf(run.state, "foe")).toBe(expected);
    }
  });
});

describe("4. Hwei, Brooding Painter: the discarding player chooses the card (R422.1.a)", () => {
  const hwei: CardInstance = { ...hweiBroodingPainter, id: "hwei" };
  const board = (hand: string[], deck: string[]) => {
    const base = makeState({
      p1: { hand, mainDeck: deck },
      p2: { hand: ["charm"], runePool: RICH },
      cards: [
        hwei,
        { ...charm, id: "charm" },
        unit("vex"),
        unit("scroll", { type: "spell" }),
        unit("tool", { type: "gear" }),
        unit("d1"),
        unit("d2"),
      ],
      permanents: [{ cardId: "hwei" }],
      battlefields: [["bf-north", "p2"]],
    });
    return { ...base, turn: { ...base.turn, player: "p2" as const, phase: "main" as const } };
  };

  it("moved by an opponent's Charm on their turn, Hwei's controller is asked which card", () => {
    let run = take(start(board(["vex", "scroll"], ["d1", "d2"])), {
      type: "playSpell",
      playerId: "p2",
      cardId: "charm",
      modes: [1],
      targets: ["hwei", "bf-north"],
    });
    for (let guard = 0; guard < 12 && run.state.pending === null && run.state.chain.length > 0; guard += 1) {
      run = take(run, { type: "passPriority", playerId: run.state.priority! });
    }
    // Drew d1, and now holds three cards: the choice is p1's, over all three.
    expect(run.state.pending?.player).toBe("p1");
    expect(run.state.pending?.prompt).toMatchObject({ kind: "chooseFromRevealed", keep: 1 });
    expect([...(run.state.pending?.prompt as { legal: string[] }).legal].sort()).toEqual(["d1", "scroll", "vex"]);
    expect(run.state.players.p1?.trash).toEqual([]);

    // Discarding the spell draws 1 more (the Spell arm), not Vex's +3.
    run = resolve(take(run, { type: "decide", playerId: "p1", targets: ["scroll"] }));
    expect(run.state.players.p1?.trash).toEqual(["scroll"]);
    expect([...run.state.players.p1!.hand].sort()).toEqual(["d1", "d2", "vex"]);
    expect(mightOf(run.state, "hwei")).toBe(5);
  });

  it("choosing the unit gives Hwei +3 [M] this turn", () => {
    let run = take(start(board(["scroll", "vex"], ["d1", "d2"])), { type: "playSpell", playerId: "p2", cardId: "charm", modes: [1], targets: ["hwei", "bf-north"] });
    run = resolve(run, ["vex"]);
    expect(run.state.players.p1?.trash).toEqual(["vex"]);
    expect(mightOf(run.state, "hwei")).toBe(8);
  });

  it("with one card in hand after the draw there is nothing to choose", () => {
    let run = take(start(board([], ["d1", "d2"])), { type: "playSpell", playerId: "p2", cardId: "charm", modes: [1], targets: ["hwei", "bf-north"] });
    for (let guard = 0; guard < 12 && run.state.pending === null && run.state.chain.length > 0; guard += 1) {
      run = take(run, { type: "passPriority", playerId: run.state.priority! });
    }
    expect(run.state.players.p1?.trash).toEqual(["d1"]);
  });
});

describe("5. an optional trigger whose cost cannot be paid is not offered (R383.3.b.1)", () => {
  const asks = (run: Run) => run.events.filter((e) => e.type === "decisionRequired" && e.kind === "confirmOptional").length;
  const withRunes = (state: GameState, runes: [string, "body" | "calm" | "fury", boolean][]): GameState => ({
    ...state,
    runes: Object.fromEntries(runes.map(([id, domain, exhausted]) => [id, { cardId: id, domain, exhausted }])),
  });

  describe("Battle Mistress: you may exhaust me to play a Gold", () => {
    const board = (legendExhausted: boolean) =>
      withRunes(
        makeState({
          p1: { legend: "bm", runes: ["r1"], legendExhausted },
          cards: [{ ...battleMistress, id: "bm" }, runeCard("r1", "body")],
        }),
        [["r1", "body", false]],
      );
    const recycle = (state: GameState) => take(start(state), { type: "activateAbility", playerId: "p1", sourceId: "r1", abilityIndex: 1 });

    it("asks while the Legend is ready", () => {
      const run = recycle(board(false));
      expect(run.state.pending?.prompt.kind).toBe("confirmOptional");
    });
    it("does not ask once the Legend is exhausted", () => {
      const run = recycle(board(true));
      expect(asks(run)).toBe(0);
      expect(run.state.pending).toBeNull();
      expect(run.state.chain).toEqual([]);
      expect(run.events.some((e) => e.type === "abilityDeclined" && e.cardId === "bm")).toBe(true);
    });
  });

  describe("Emperor's Dais: you may pay [1]", () => {
    const board = (p1: Partial<PlayerState>, runes: [string, "body" | "calm" | "fury", boolean][] = []) =>
      withRunes(
        makeState({
          p1,
          cards: [{ ...emperorsDais, id: "bf-north" }, unit("ally"), ...runes.map(([id, domain]) => runeCard(id, domain)), { ...scornOfTheMoon, id: "scorn" }],
          permanents: [{ cardId: "ally" }],
          battlefields: ["bf-north"],
        }),
        runes,
      );
    /** Moves in, and passes the showdown so the conquer happens. */
    const conquer = (state: GameState): Run => {
      let run = take(start(state), { type: "standardMove", playerId: "p1", cardId: "ally", destination: NORTH });
      for (let guard = 0; guard < 6 && run.state.showdown !== null && run.state.pending === null; guard += 1) {
        run = take(run, { type: "passFocus", playerId: run.state.showdown.focus });
      }
      return run;
    };

    it("no runes and an empty pool: not asked", () => {
      const run = conquer(board({}));
      expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
      expect(asks(run)).toBe(0);
      expect(run.state.pending).toBeNull();
    });
    it("only exhausted runes: not asked (a rune recycled gives Power, not Energy)", () => {
      const run = conquer(board({ runes: ["r1"] }, [["r1", "fury", true]]));
      expect(asks(run)).toBe(0);
    });
    it("one ready rune: asked, and the rune may be tapped while answering", () => {
      let run = conquer(board({ runes: ["r1"] }, [["r1", "fury", false]]));
      expect(run.state.pending?.prompt.kind).toBe("confirmOptional");
      run = take(run, { type: "activateAbility", playerId: "p1", sourceId: "r1", abilityIndex: 0 });
      run = resolve(take(run, { type: "decide", playerId: "p1", perform: true }), ["ally"]);
      expect(run.state.players.p1?.hand).toContain("ally");
    });
    it("Energy already in the pool: asked", () => {
      const run = conquer(board({ runePool: pool({ energy: 1 }) }));
      expect(run.state.pending?.prompt.kind).toBe("confirmOptional");
    });
    it("a ready Legend that Adds Energy counts; an exhausted one does not", () => {
      const battery: CardInstance = { ...scornOfTheMoon, id: "scorn", abilities: [activated([{ kind: "exhaustSelf" }], { op: "addEnergy", amount: 1 }, "reaction")] };
      const having = (legendExhausted: boolean) => {
        const state = board({ legend: "scorn", legendExhausted });
        return { ...state, cards: { ...state.cards, scorn: battery } };
      };
      expect(conquer(having(false)).state.pending?.prompt.kind).toBe("confirmOptional");
      expect(asks(conquer(having(true)))).toBe(0);
    });
    it("Scorn of the Moon's Energy is for showdowns only, and the conquer comes after one: not asked", () => {
      expect(asks(conquer(board({ legend: "scorn" })))).toBe(0);
    });
    // R187.5 — a Gold [Add]s [A], which is Power: it pays no part of a [1].
    // It used to be counted as a point of Energy as well, whoever the Legend
    // was, so a player with a Gold and no ready rune was asked a "yes" that
    // could only decline.
    const withGold = (p1: Partial<PlayerState>, legend?: CardInstance): GameState => {
      const state = board(p1);
      return {
        ...state,
        cards: { ...state.cards, gold: tokenCard("gold", "gold"), ...(legend !== undefined ? { [legend.id]: legend } : {}) },
        permanents: { ...state.permanents, gold: { cardId: "gold", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } },
      };
    };
    it("a Gold and no ready rune: not asked (Gold adds Power, not Energy)", () => {
      const run = conquer(withGold({}));
      expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
      expect(asks(run)).toBe(0);
      expect(run.state.pending).toBeNull();
    });
    it("a Gold under Chem-Baroness within 3 of the Victory Score adds [1] too: asked", () => {
      const baroness: CardInstance = { ...chemBaroness, id: "cb" };
      expect(conquer(withGold({ legend: "cb", points: 5 }, baroness)).state.pending?.prompt.kind).toBe("confirmOptional");
      expect(asks(conquer(withGold({ legend: "cb", points: 0 }, baroness)))).toBe(0);
    });
  });

  describe("Blade Dancer: you may exhaust me and pay [A]", () => {
    const pick: CardInstance = {
      ...unit("pick", { type: "spell" }),
      abilities: [{ ...activated([], seq()), targeting: { filters: [{ type: "unit", controller: "friendly" }] } }],
    };
    const board = (p1: Partial<PlayerState>, runes: [string, "body" | "calm" | "fury", boolean][] = []) =>
      withRunes(
        makeState({
          p1: { legend: "bd", hand: ["pick"], ...p1 },
          cards: [{ ...bladeDancer, id: "bd" }, pick, unit("ally"), ...runes.map(([id, domain]) => runeCard(id, domain))],
          permanents: [{ cardId: "ally", exhausted: true }],
        }),
        runes,
      );
    const choose = (state: GameState) => take(start(state), { type: "playSpell", playerId: "p1", cardId: "pick", targets: ["ally"] });

    it("no Power anywhere: not asked", () => {
      expect(asks(choose(board({})))).toBe(0);
    });
    it("Legend exhausted: not asked, whatever the runes", () => {
      expect(asks(choose(board({ legendExhausted: true, runes: ["r1"] }, [["r1", "calm", false]])))).toBe(0);
    });
    it("an exhausted rune can still be recycled for the [A]: asked", () => {
      const run = choose(board({ runes: ["r1"] }, [["r1", "calm", true]]));
      expect(run.state.pending?.prompt.kind).toBe("confirmOptional");
    });
  });
});

describe("6. Scorn of the Moon pays for Diana, Lunari as a showdown begins", () => {
  const board = (turn: "p1" | "p2") => {
    const base = makeState({
      p1: { legend: "scorn", runes: ["r1"], mainDeck: ["d1", "d2"] },
      cards: [{ ...scornOfTheMoon, id: "scorn" }, { ...dianaLunari, id: "diana" }, unit("raider"), unit("d1", { type: "spell" }), unit("d2"), runeCard("r1", "fury")],
      permanents:
        turn === "p1"
          ? [{ cardId: "diana" }]
          : [{ cardId: "diana", location: NORTH }, { cardId: "raider", controller: "p2" }],
      battlefields: turn === "p1" ? ["bf-north"] : [["bf-north", "p1"]],
    });
    return {
      ...base,
      turn: { ...base.turn, player: turn, phase: "main" as const },
      runes: { r1: { cardId: "r1", domain: "fury" as const, exhausted: false } },
    };
  };
  const legendAdd = (state: GameState) =>
    legalActions(state, "p1").find((a) => a.type === "activateAbility" && a.sourceId === "scorn");

  for (const turn of ["p1", "p2"] as const) {
    it(`on ${turn === "p1" ? "her controller's own" : "the opponent's"} turn: the Legend is offered, and its Energy pays the [1]`, () => {
      let run = take(
        start(board(turn)),
        turn === "p1"
          ? { type: "standardMove", playerId: "p1", cardId: "diana", destination: NORTH }
          : { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH },
      );
      expect(run.state.showdown?.battlefieldId).toBe("bf-north");
      expect(run.state.pending).toMatchObject({ player: "p1", prompt: { kind: "confirmOptional" } });
      const add = legendAdd(run.state);
      expect(add).toBeDefined();
      run = take(run, add!);
      run = take(run, { type: "decide", playerId: "p1", perform: true });
      expect(run.events.some((e) => e.type === "costPaid" && e.cardId === "diana")).toBe(true);
      // The rune was not touched.
      expect(run.state.runes.r1?.exhausted).toBe(false);
      expect(run.state.players.p1?.runes).toEqual(["r1"]);
      expect(run.state.players.p1?.legendExhausted).toBe(true);
    });
  }

  it("with no rune at all, the Legend alone makes the question a real one", () => {
    const state = board("p1");
    const bare: GameState = { ...state, runes: {}, players: { ...state.players, p1: { ...state.players.p1!, runes: [] } } };
    const run = take(start(bare), { type: "standardMove", playerId: "p1", cardId: "diana", destination: NORTH });
    expect(run.state.pending).toMatchObject({ player: "p1", prompt: { kind: "confirmOptional" } });
  });

  it("the answers are still listed first, the funding after them", () => {
    const run = take(start(board("p1")), { type: "standardMove", playerId: "p1", cardId: "diana", destination: NORTH });
    const offered = legalActions(run.state, "p1");
    expect(offered.slice(0, 2).map((a) => a.type)).toEqual(["decide", "decide"]);
    expect(offered.filter((a) => a.type === "activateAbility").map((a) => (a as { sourceId: string }).sourceId).sort()).toEqual(["r1", "r1", "scorn"]);
    // And nothing is offered to the player who was not asked.
    expect(legalActions(run.state, "p2")).toEqual([]);
  });
});

describe("7. Ravenbloom Student: when you play a spell, give me +1 [M] this turn", () => {
  const student: CardInstance = { ...ravenbloomStudent, id: "student" };
  const board = () => {
    const state = makeState({
      p1: { hand: ["smoke", "ride"], runePool: RICH },
      p2: { hand: ["defy"], runePool: RICH },
      cards: [student, { ...smokeScreen, id: "smoke" }, { ...rideTheWind, id: "ride" }, { ...defy, id: "defy" }, unit("foe", { might: 6 })],
      permanents: [{ cardId: "student" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    return state;
  };

  it("a spell that resolves gives her +1", () => {
    const run = resolve(take(start(board()), { type: "playSpell", playerId: "p1", cardId: "smoke", targets: ["foe"] }));
    expect(mightOf(run.state, "student")).toBe(3);
    expect(run.events).toContainEqual(expect.objectContaining({ type: "mightModified", cardId: "student", amount: 1 }));
  });

  it("a spell that is countered was still played: she is 3, and 4 after Ride the Wind", () => {
    let run = take(start(board()), { type: "playSpell", playerId: "p1", cardId: "smoke", targets: ["foe"] });
    // Her trigger is above Smoke Screen; p2 answers the spell with Defy.
    for (let guard = 0; guard < 6 && run.state.chain.length > 1 && run.state.priority === "p1"; guard += 1) {
      run = take(run, { type: "passPriority", playerId: "p1" });
    }
    const defyNow = legalActions(run.state, "p2").find((a) => a.type === "playSpell" && a.cardId === "defy");
    expect(defyNow).toBeDefined();
    run = resolve(take(run, defyNow!));
    expect(run.events.some((e) => e.type === "spellCountered" && e.cardId === "smoke")).toBe(true);
    expect(mightOf(run.state, "foe")).toBe(6);
    expect(mightOf(run.state, "student")).toBe(3);

    run = resolve(take(run, { type: "playSpell", playerId: "p1", cardId: "ride", targets: ["student", "bf-north"] }));
    expect(run.state.permanents.student?.location).toEqual(NORTH);
    expect(mightOf(run.state, "student")).toBe(4);
  });

  it("the +1 ends with the turn (R317.2.c)", () => {
    let run = resolve(take(start(board()), { type: "playSpell", playerId: "p1", cardId: "smoke", targets: ["foe"] }));
    run = resolve(take(run, { type: "endTurn", playerId: "p1" }));
    expect(mightOf(run.state, "student")).toBe(2);
  });

  it("an opponent's spell does nothing for her", () => {
    const base = board();
    const theirs: GameState = { ...base, turn: { ...base.turn, player: "p2" }, players: { ...base.players, p2: { ...base.players.p2!, hand: ["smoke"] } } };
    const run = resolve(take(start(theirs), { type: "playSpell", playerId: "p2", cardId: "smoke", targets: ["foe"] }));
    expect(mightOf(run.state, "student")).toBe(2);
  });
});

describe("8. Falling Star: Deal 3 to a unit. Deal 3 to a unit.", () => {
  const star: CardInstance = { ...fallingStar, id: "star" };
  const board = (units: { cardId: string; controller?: "p1" | "p2" }[]) =>
    makeState({
      p1: { hand: ["star"], runePool: RICH },
      cards: [star, unit("foe", { might: 6 }), unit("mine", { might: 6 }), unit("other", { might: 2 })],
      permanents: units,
    });
  const offers = (state: GameState) =>
    legalActions(state, "p1")
      .filter((a) => a.type === "playSpell" && a.cardId === "star")
      .map((a) => (a as { targets?: string[] }).targets?.join("+"))
      .sort();

  it("with one unit on the board it can be cast, choosing that unit twice: 6 damage", () => {
    const state = board([{ cardId: "foe", controller: "p2" }]);
    expect(offers(state)).toEqual(["foe+foe"]);
    const run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "star", targets: ["foe", "foe"] }));
    expect(run.state.permanents.foe).toBeUndefined();
    expect(run.state.players.p2?.trash).toContain("foe");
  });

  it("with an enemy and a friendly unit, both may go to the enemy; the friendly one is never forced", () => {
    const state = board([{ cardId: "foe", controller: "p2" }, { cardId: "mine" }]);
    expect(offers(state)).toEqual(["foe+foe", "foe+mine", "mine+foe", "mine+mine"]);
    const run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "star", targets: ["foe", "foe"] }));
    expect(run.state.permanents.foe).toBeUndefined();
    expect(run.state.permanents.mine?.damage).toBe(0);
  });

  it("two different units take 3 each", () => {
    const state = board([{ cardId: "foe", controller: "p2" }, { cardId: "other", controller: "p2" }]);
    const run = resolve(take(start(state), { type: "playSpell", playerId: "p1", cardId: "star", targets: ["foe", "other"] }));
    expect(run.state.permanents.foe?.damage).toBe(3);
    expect(run.state.permanents.other).toBeUndefined();
  });

  it("with no unit on the board it cannot be cast (R355.8)", () => {
    expect(offers(board([]))).toEqual([]);
  });
});

describe("9. a copy keeps what it copied after its source leaves the board (R477.1.b.1.b)", () => {
  const yi: CardInstance = { ...masterYiTempered, id: "yi" };
  const image = (id: string): CardInstance => ({ ...mirrorImage, id });
  const slay: CardInstance = {
    ...unit("slay", { type: "spell" }),
    abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" }] } }],
  };
  const reflections = (state: GameState) =>
    Object.values(state.permanents)
      .filter((p) => state.cards[p.cardId]?.isToken === true)
      .map((p) => p.cardId);
  const looksLikeYi = (state: GameState, cardId: string) => {
    const seen = characteristicsOf(state, cardId);
    expect(seen.name).toBe("Master Yi, Tempered");
    expect(mightOf(state, cardId)).toBe(4);
    expect(seen.keywords).toContain("hunt");
    expect(seen.keywords).toContain("temporary");
    expect(seen.tags).toContain("Master Yi");
  };
  const board = () =>
    makeState({
      p1: { hand: ["m1", "m2", "slay", "slay2"], runePool: RICH },
      cards: [yi, image("m1"), image("m2"), slay, { ...slay, id: "slay2" }],
      permanents: [{ cardId: "yi" }],
    });
  const cast = (run: Run, cardId: string, target: string) =>
    resolve(take(run, { type: "playSpell", playerId: "p1", cardId, targets: [target] }));

  it("Reflection B copies Reflection A, a copy of Master Yi; A dies; B is still Yi", () => {
    let run = cast(start(board()), "m1", "yi");
    const [a] = reflections(run.state);
    looksLikeYi(run.state, a!);
    run = cast(run, "m2", a!);
    const b = reflections(run.state).find((id) => id !== a)!;
    looksLikeYi(run.state, b);

    run = cast(run, "slay", a!);
    expect(run.state.permanents[a!]).toBeUndefined();
    looksLikeYi(run.state, b);

    // And with Yi himself gone as well.
    run = cast(run, "slay2", "yi");
    expect(run.state.permanents.yi).toBeUndefined();
    looksLikeYi(run.state, b);
  });

  it("the single link: the copied unit itself leaves the board, the copy stays a copy", () => {
    let run = cast(start(board()), "m1", "yi");
    const [a] = reflections(run.state);
    run = cast(run, "slay", "yi");
    expect(run.state.permanents.yi).toBeUndefined();
    looksLikeYi(run.state, a!);
  });

  it("a copy does not pick up what its source becomes afterwards", () => {
    // B copies A while A is Yi. A later Might change on A is A's alone.
    let run = cast(start(board()), "m1", "yi");
    const [a] = reflections(run.state);
    run = cast(run, "m2", a!);
    const b = reflections(run.state).find((id) => id !== a)!;
    const pumped = execute(run.state, modifyMight(3, "thisTurn"), { controller: "p1", sourceId: "yi", targets: [a!] }).state;
    expect(mightOf(pumped, a!)).toBe(7);
    expect(mightOf(pumped, b)).toBe(4);
  });
});

describe("8b. Skyward Strike: Move an enemy unit. [Level 6] [Stun] an enemy unit.", () => {
  it("the [Stun] is its own instruction, so it may fall on the unit that was moved", () => {
    const state = makeState({
      p1: { hand: ["sky"], runePool: RICH, xp: 6 },
      cards: [{ ...skywardStrike, id: "sky" }, unit("foe", { might: 3 })],
      permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const offered = legalActions(state, "p1").filter((a) => a.type === "playSpell" && a.cardId === "sky" && a.targets?.[0] === "foe" && a.targets?.[1] === "foe");
    expect(offered.length).toBeGreaterThan(0);
    const run = resolve(take(start(state), offered[0]!));
    expect(run.state.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
    expect(run.state.permanents.foe?.stunned).toBe(true);
  });
});

/**
 * Reported by players and checked against the rules: the engine was right in
 * each, and these pin that down.
 */
describe("9. reported, and right as the rules stand", () => {
  // R359.3.e.6 — "Instructions that can't be followed ... are ignored.
  // Example: A player plays Ride the Wind choosing to move their unit at
  // Vilemaw's Lair to base. Base is a legal move destination for Ride the
  // Wind, but on resolution ... the move instruction will be ignored because
  // Vilemaw's restriction makes the instruction impossible." Charm's "to its
  // base" is the same choice: legal to make, and it moves nothing.
  describe("Charm on an enemy unit at Vilemaw's Lair", () => {
    const board = () =>
      makeState({
        p1: { hand: ["charm"], runePool: RICH },
        cards: [{ ...charm, id: "charm" }, { ...vilemawsLair, id: "bf-north" }, unit("south"), unit("foe", { might: 3 })],
        permanents: [{ cardId: "foe", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"], "south"],
      });
    const toBase: Action = { type: "playSpell", playerId: "p1", cardId: "charm", modes: [0], targets: ["foe"] };

    it("to base is a legal choice (the rule's own example)", () => {
      expect(legalActions(board(), "p1").some((a) => a.type === "playSpell" && a.cardId === "charm" && a.modes?.[0] === 0 && a.targets?.[0] === "foe")).toBe(true);
    });
    it("and the move is ignored on resolution: the unit stays at the Lair", () => {
      const run = resolve(take(start(board()), toBase));
      expect(run.state.permanents.foe?.location).toEqual(NORTH);
      expect(types(run)).not.toContain("unitMoved");
      expect(run.state.players.p1?.trash).toContain("charm");
    });
    it("to another battlefield still moves it: the Lair only names the base", () => {
      const run = resolve(take(start(board()), { type: "playSpell", playerId: "p1", cardId: "charm", modes: [1], targets: ["foe", "south"] }));
      expect(run.state.permanents.foe?.location).toEqual({ kind: "battlefield", id: "south" });
    });
  });

  // R466.1.a.1 — the Combat Cleanup inserts "3c. Heal all Units." All units,
  // not the ones that fought: a unit in base damaged by a spell earlier in
  // the turn is healed when a combat elsewhere ends.
  it("a combat's cleanup heals a damaged unit that was not in it (R466.1.a.1)", () => {
    const state = makeState({
      cards: [unit("yi", { might: 4 }), unit("bystander", { might: 5 }), unit("raider", { might: 3 }), unit("guard", { might: 1 })],
      permanents: [
        { cardId: "yi", controller: "p2", damage: 2 },
        { cardId: "bystander", damage: 1 },
        { cardId: "raider" },
        { cardId: "guard", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
    let run = take(start(state), { type: "standardMove", playerId: "p1", cardId: "raider", destination: NORTH });
    for (let guard = 0; guard < 6 && run.state.showdown !== null && run.state.pending === null; guard += 1) {
      run = take(run, { type: "passFocus", playerId: run.state.showdown.focus });
    }
    run = resolve(run);
    expect(run.state.battlefields["bf-north"]?.controller).toBe("p1");
    expect(run.state.permanents.yi?.damage).toBe(0);
    expect(run.state.permanents.bystander?.damage).toBe(0);
  });

  // R310.1.a — "By default, cards can be played and abilities activated only
  // when a player has priority on their turn in a Neutral Open state."
  // Bloodharbor Ripper's "[1], Exhaust:" prints no [Action] or [Reaction].
  describe("Bloodharbor Ripper prints no speed", () => {
    const board = () =>
      makeState({
        p1: { legend: "br", runePool: RICH },
        cards: [{ ...bloodharborRipper, id: "br" }, unit("south"), unit("ally"), unit("scout"), unit("guard", { might: 5 })],
        permanents: [{ cardId: "ally", location: { kind: "battlefield", id: "south" } }, { cardId: "scout" }, { cardId: "guard", controller: "p2", location: NORTH }],
        battlefields: [["bf-north", "p2"], ["south", "p1"]],
      });
    const use: Action = { type: "activateAbility", playerId: "p1", sourceId: "br", abilityIndex: 0, targets: ["ally"] };
    const offered = (state: GameState) => legalActions(state, "p1").some((a) => a.type === "activateAbility" && a.sourceId === "br");

    it("is offered in the main phase with nothing going on", () => {
      expect(offered(board())).toBe(true);
      expect(applyAction(board(), use).ok).toBe(true);
    });
    it("is not offered inside a showdown, on its controller's own turn either", () => {
      const run = take(start(board()), { type: "standardMove", playerId: "p1", cardId: "scout", destination: NORTH });
      expect(run.state.showdown).not.toBeNull();
      expect(run.state.showdown?.focus).toBe("p1");
      expect(offered(run.state)).toBe(false);
      expect(applyAction(run.state, use).ok).toBe(false);
    });
  });
});
