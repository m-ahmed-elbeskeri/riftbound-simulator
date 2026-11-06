import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { activated, dealDamage, draw, kill, spell } from "../src/builders.js";
import { FREE } from "../src/cost.js";
import { block } from "../src/decks/akali.js";
import { hereToHelp } from "../src/decks/body-sfd.js";
import { flash } from "../src/decks/diana.js";
import { lastCaress } from "../src/decks/multi-rad.js";
import { blastconeFae, temporalBreach } from "../src/decks/teemo.js";
import { NO_TARGET } from "../src/decisions.js";
import { narrowToHiddenBattlefield } from "../src/hidden.js";
import type { GameEvent } from "../src/events.js";
import { mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location } from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";

/**
 * The Hidden changes of the 2026-10-09 Core Rules (effective 16 October),
 * against riftbound-core-rules.md's R811. Cited "(2026-10-09)".
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const P1_BASE: Location = { kind: "base", player: "p1" };

const BREACH: CardInstance = { ...temporalBreach, id: "breach" };
const FLASH: CardInstance = { ...flash, id: "flash" };
const FAE: CardInstance = { ...blastconeFae, id: "fae" };
const CARESS: CardInstance = { ...lastCaress, id: "caress" };
const HELP: CardInstance = { ...hereToHelp, id: "help" };
const BLOCK: CardInstance = { ...block, id: "block" };
/** A [Hidden] spell whose only choice is an enemy unit: none stands north. */
const SNIPE: CardInstance = {
  ...spell("snipe", "Snipe", FREE, dealDamage(1), ["hidden", "action"]),
  abilities: [{ ...activated([], dealDamage(1), "action"), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }],
};
/** [Reaction] Kill a unit. */
const ZAP: CardInstance = {
  ...spell("zap", "Zap", FREE, kill(0), ["reaction"]),
  abilities: [{ ...activated([], kill(0), "reaction"), targeting: { filters: [{ type: "unit" }] } }],
};
/** A ping p2 casts to put a chain up on their own turn. */
const PING: CardInstance = { ...spell("ping", "Ping", FREE, draw(1), ["action"]), abilities: [activated([], draw(1), "action")] };

interface Run {
  state: GameState;
  events: GameEvent[];
}

function take(run: Run, action: Action): Run {
  const result = applyAction(run.state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: [...run.events, ...result.events] };
}

/** Plays out answers and priority, `prefer` picking an answer where wanted. */
function settle(from: Run, prefer: (options: Action[]) => Action | undefined = () => undefined): Run {
  let run = from;
  for (let guard = 0; guard < 60; guard += 1) {
    const { state } = run;
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter((a) => a.type === "decide");
      next = prefer(options) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    }
    if (next === undefined) break;
    run = take(run, next);
  }
  return run;
}

const naming = (id: CardId) => (options: Action[]) =>
  options.find((a) => a.type === "decide" && a.targets?.includes(id));

/**
 * p1's turn 2. p1 holds bf-north with a 4 [M] "guard" there; p2 holds bf-south
 * with a 4 [M] "foe". `hidden` is facedown at bf-north since turn 1 (or since
 * `hiddenOnTurn`).
 */
function board(options: {
  hidden: CardInstance;
  hiddenOnTurn?: number;
  hand?: CardInstance[];
  p2Hand?: CardInstance[];
  extra?: CardInstance[];
  permanents?: { cardId: CardId; controller?: "p1" | "p2"; location?: Location }[];
  south?: "p1" | "p2";
  turnPlayer?: "p1" | "p2";
}): GameState {
  const hand = options.hand ?? [];
  const base = makeState({
    p1: { hand: hand.map((card) => card.id), mainDeck: ["d1", "d2"], runePool: pool({ energy: 9, power: { body: 3 } }) },
    p2: { hand: (options.p2Hand ?? []).map((card) => card.id), mainDeck: ["d3", "d4"] },
    cards: [
      options.hidden,
      ...hand,
      ...(options.p2Hand ?? []),
      ...(options.extra ?? []),
      unit("guard", { might: 4 }),
      unit("foe", { might: 4 }),
      unit("d1"),
      unit("d2"),
      unit("d3"),
      unit("d4"),
    ],
    permanents: [
      { cardId: "guard", controller: "p1", location: NORTH },
      { cardId: "foe", controller: "p2", location: SOUTH },
      ...(options.permanents ?? []),
    ],
    battlefields: [
      ["bf-north", "p1"],
      ["bf-south", options.south ?? "p2"],
    ],
  });
  return {
    ...base,
    turn: { player: options.turnPlayer ?? "p1", phase: "main", number: 2 },
    facedown: { "bf-north": { cardId: options.hidden.id, controller: "p1", hiddenOnTurn: options.hiddenOnTurn ?? 1 } },
  };
}

const start = (state: GameState): Run => ({ state, events: [] });
const cast = (cardId: CardId, targets: CardId[] = []): Action => ({ type: "playSpell", playerId: "p1", cardId, targets });
const playUnit = (cardId: CardId, destination: Location): Action => ({ type: "playUnitFromHand", playerId: "p1", cardId, destination });

/** The newest chain item's target prompt, once priority has been passed up to it. */
function targetPrompt(state: GameState): CardId[] {
  return state.pending?.prompt.kind === "chooseTargets" ? [...state.pending.prompt.legal].sort() : [];
}

describe("R811.6 (2026-10-09): [Reaction] from the turn after it is hidden", () => {
  /** p2's turn, with p2's Ping on the chain and p1 holding priority. */
  function answering(hiddenOnTurn: number): GameState {
    const state = board({ hidden: BLOCK, hiddenOnTurn, p2Hand: [PING], turnPlayer: "p2" });
    const pinged = take(start(state), { type: "playSpell", playerId: "p2", cardId: "ping", targets: [] }).state;
    return take(start(pinged), { type: "passPriority", playerId: "p2" }).state;
  }

  it("hidden on an earlier turn, an [Action] spell is played from facedown as a [Reaction]", () => {
    const state = answering(1);
    expect(state.priority).toBe("p1");
    expect(applyAction(state, cast("block", ["guard"])).ok).toBe(true);
  });

  it("hidden this turn, it is not played at all (already so: R811.1.b)", () => {
    const state = answering(2);
    expect(applyAction(state, cast("block", ["guard"])).ok).toBe(false);
    expect(legalActions(state, "p1").some((a) => a.type === "playSpell" && a.cardId === "block")).toBe(false);
  });
});

describe("R811.1.d.2 and R359.3.e.2.a (2026-10-09): a hidden spell's targets are held to the battlefield it was played from", () => {
  it("Temporal Breach mistargets once its unit has moved to a different location", () => {
    let run = take(start(board({ hidden: BREACH, hand: [FLASH] })), cast("breach", ["guard"]));
    // p1 answers their own spell: Flash moves the guard home first.
    run = take(run, cast("flash", ["guard", NO_TARGET]));
    run = settle(run);

    expect(run.state.permanents.guard?.location).toEqual(P1_BASE);
    // Before, Breach banished it from the base and played it back there.
    expect(run.events.some((e) => e.type === "unitPlayed" && e.cardId === "guard")).toBe(false);
    expect(run.events.some((e) => e.type === "banished" && e.cardId === "guard")).toBe(false);
  });

  it("left where it was, the unit is banished and played back there", () => {
    const run = settle(take(start(board({ hidden: BREACH })), cast("breach", ["guard"])));

    expect(run.events.some((e) => e.type === "unitPlayed" && e.cardId === "guard")).toBe(true);
    expect(run.state.permanents.guard?.location).toEqual(NORTH);
  });

  it("a target the exception let it choose elsewhere is not held there", () => {
    let run = take(start(board({ hidden: SNIPE })), cast("snipe", ["foe"]));
    const item = run.state.chain[0];
    expect(item?.kind === "spell" ? item.hiddenFree : undefined).toEqual([0]);

    run = settle(run);
    expect(run.state.permanents.foe?.damage).toBe(1);
  });
});

describe("R811.1.d.3 (2026-10-09): a hidden permanent's play effect chooses where it was played to", () => {
  it("Blastcone Fae played elsewhere under Last Caress chooses there, not where it was hidden (already so)", () => {
    let run = settle(take(start(board({ hidden: FAE, hand: [CARESS] })), cast("caress")));
    run = take(run, playUnit("fae", SOUTH));

    expect(run.state.permanents.fae?.location).toEqual(SOUTH);
    expect(targetPrompt(run.state)).toEqual(["fae", "foe"]);
  });

  it("notes that battlefield on the play effect as it triggers", () => {
    const run = take(start(board({ hidden: FAE })), playUnit("fae", NORTH));
    const item = run.state.chain[0];
    expect(item?.kind === "trigger" ? item.hiddenAt : undefined).toBe("bf-north");
  });
});

describe("R811.1.d.3.a (2026-10-09): the play effect reads its source", () => {
  /**
   * No action here can take a unit off the board between its play and its play
   * effect's choice: the effect is asked straight after the play's cleanup, and a
   * pending trigger's costs are paid only once every pending choice is made. So
   * this asks the narrowing as `triggerTargetChoices` does with the source gone.
   */
  it("a source gone before the play effect finalizes leaves it no legal target", () => {
    const state = board({ hidden: FAE });
    // Before, a gone source was not narrowed at all: every unit was offered.
    expect(narrowToHiddenBattlefield(state, ["guard", "foe"], "bf-north", true)).toEqual([]);
    expect(narrowToHiddenBattlefield(state, ["guard", "foe", NO_TARGET], "bf-north", true)).toEqual([NO_TARGET]);
    // A choice the exception frees (nothing there qualifies) never read the source.
    expect(narrowToHiddenBattlefield(state, ["foe"], "bf-north", true)).toEqual(["foe"]);
    expect(narrowToHiddenBattlefield(state, ["guard", "foe"], "bf-north")).toEqual(["guard"]);
  });

  it("a source gone before it resolves makes it mistarget", () => {
    const state = board({ hidden: FAE, p2Hand: [ZAP] });
    let run = take(start(state), playUnit("fae", NORTH));
    run = take(run, { type: "decide", playerId: "p1", targets: ["guard"] });
    run = take(run, { type: "passPriority", playerId: "p1" });
    // p2 kills the Fae in response.
    run = take(run, { type: "playSpell", playerId: "p2", cardId: "zap", targets: ["fae"] });
    run = settle(run);

    expect(run.state.permanents.fae).toBeUndefined();
    // Before, the guard still took the -2 [M].
    expect(mightOf(run.state, "guard")).toBe(4);
  });

  it("a target that moved away from that battlefield mistargets too", () => {
    const state = board({ hidden: FAE, hand: [FLASH] });
    let run = take(start(state), playUnit("fae", NORTH));
    run = take(run, { type: "decide", playerId: "p1", targets: ["guard"] });
    run = take(run, cast("flash", ["guard", NO_TARGET]));
    run = settle(run);

    expect(run.state.permanents.guard?.location).toEqual(P1_BASE);
    expect(mightOf(run.state, "guard")).toBe(4);
  });

  it("with its source and its target in place, it resolves", () => {
    let run = take(start(board({ hidden: FAE })), playUnit("fae", NORTH));
    run = settle(take(run, { type: "decide", playerId: "p1", targets: ["guard"] }));

    expect(mightOf(run.state, "guard")).toBe(2);
  });
});

describe("R811.1.d.5 (2026-10-09): a unit a hidden spell plays goes to its battlefield", () => {
  it("Here to Help played from facedown plays the unit where it was played from, with no choice", () => {
    const big = unit("big", { might: 5, cost: { energy: 5, power: {}, anyPower: 0 } });
    const state = board({ hidden: HELP, hand: [big], south: "p1", permanents: [{ cardId: "holder", location: SOUTH }], extra: [unit("holder")] });
    // Whatever is offered, ask for the south: before, it was offered and taken.
    const run = settle(take(start(state), cast("help")), (options) => naming("big")(options) ?? naming("bf-south")(options));

    expect(run.state.permanents.big?.location).toEqual(NORTH);
  });

  it("played from hand, its player still chooses among the battlefields they control", () => {
    const big = unit("big", { might: 5, cost: { energy: 5, power: {}, anyPower: 0 } });
    const state = board({ hidden: unit("spare"), hand: [HELP, big], south: "p1", permanents: [{ cardId: "holder", location: SOUTH }], extra: [unit("holder")] });
    const run = settle(take(start(state), cast("help")), (options) => naming("big")(options) ?? naming("bf-south")(options));

    expect(run.state.permanents.big?.location).toEqual(SOUTH);
  });
});
