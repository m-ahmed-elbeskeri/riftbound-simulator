/**
 * Group B of the fixes found while porting the engine to Rust (port/MISMATCHES.md).
 * Each test reproduces one entry on a board a real game could reach, through
 * `applyAction`, so the golden export replays it on the Rust port too.
 */
import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { NO_TARGET } from "../src/decisions.js";
import type { GameEvent } from "../src/events.js";
import { legalActions } from "../src/legal.js";
import type { CardId, CardInstance, GameState, Location, PlayerId } from "../src/state.js";
import { zhonyasHourglass } from "../src/decks/akali.js";
import { cataclysmicDuel } from "../src/decks/body-ven.js";
import { sorakaWanderer } from "../src/decks/order-sfd.js";
import { bulletTime, twistedFateGambler } from "../src/decks/chaos-ogn.js";
import { dealDamage } from "../src/builders.js";
import { kiBarrier } from "../src/decks/order-ven.js";
import { viktorLeader } from "../src/decks/order-ogn.js";
import { gravityField } from "../src/decks/mind-rad.js";
import { ravenbornTome } from "../src/decks/fury-ogn.js";
import { astralHeron, thresholdOfTheGray } from "../src/decks/vex.js";
import { tiannaCrownguard } from "../src/decks/calm-sfd.js";
import { cost } from "./fixtures.js";
import { firestorm } from "../src/decks/fury-ogn.js";
import { dancingGrenade, lotusTrap } from "../src/decks/fury-unl.js";
import { counterStrike } from "../src/decks/calm-sfd.js";
import type { Effect } from "../src/abilities.js";
import { docksideLockUp } from "../src/decks/order-rad.js";
import { baronNashor } from "../src/decks/kennen.js";
import { seatOf } from "../src/state.js";
import { rekSaiSwarmQueen } from "../src/decks/champions.js";
import { makeState, pool, runeCard, unit } from "./fixtures.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const RICH = pool({ energy: 30, power: { body: 9, mind: 9, fury: 9, calm: 9, chaos: 9, order: 9 }, universalPower: 9 });

function take(state: GameState, action: Action): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused ${action.type}: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/** Plays out answers, priority and focus; `prefer` picks an answer where wanted. */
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

const naming = (id: CardId) => (options: Action[]) => options.find((a) => a.type === "decide" && a.targets?.includes(id));
const as = (card: CardInstance, id: string): CardInstance => ({ ...card, id });
const play = (state: GameState, cardId: string, playerId: PlayerId = "p1", extra: Partial<Extract<Action, { type: "playSpell" }>> = {}) =>
  take(state, { type: "playSpell", playerId, cardId, ...extra });

describe("Cataclysmic Duel with a choice of replacement (R412, R373)", () => {
  // p1 keeps one of three while holding Zhonya's Hourglass: its one replacement
  // could save either of the two doomed units, so `replacementChoices` offers
  // a choice. The kill cannot be lost to it.
  it("the rest die: the Hourglass saves the first doomed unit, the other dies", () => {
    const state = makeState({
      p1: { hand: ["duel"], runePool: RICH },
      cards: [as(cataclysmicDuel, "duel"), as(zhonyasHourglass, "hourglass"), unit("a"), unit("b"), unit("c"), unit("x"), unit("y")],
      permanents: [
        { cardId: "hourglass" },
        { cardId: "a" },
        { cardId: "b" },
        { cardId: "c" },
        { cardId: "x", controller: "p2" },
        { cardId: "y", controller: "p2" },
      ],
    });
    const done = settle(play(state, "duel"), (options, s) => (s.pending?.player === "p1" ? naming("a")(options) : naming("x")(options))).state;
    expect(done.permanents.a).toBeDefined();
    expect(done.permanents.x).toBeDefined();
    expect(done.permanents.y).toBeUndefined();
    // One of the two doomed is saved and recalled; the other is dead.
    expect(done.permanents.hourglass).toBeUndefined();
    expect(done.permanents.b).toMatchObject({ exhausted: true, damage: 0 });
    expect(done.permanents.c).toBeUndefined();
  });
});

describe("'Kill me' with two contending death replacements (R372)", () => {
  // A [Temporary] unit standing beside Soraka, Wanderer (it is weaker) while
  // its controller holds Zhonya's Hourglass: two replacements for one death.
  it("the death is replaced, not lost", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      cards: [
        as(zhonyasHourglass, "hourglass"),
        as(sorakaWanderer, "soraka"),
        unit("temp", { might: 1, keywords: ["temporary"] }),
        unit("d1"),
        unit("d2"),
        unit("d3"),
        unit("d4"),
      ],
      permanents: [{ cardId: "hourglass" }, { cardId: "soraka", location: NORTH }, { cardId: "temp", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const step = settle(take(state, { type: "endTurn", playerId: "p2" }));
    // Taken unasked, as `kill` takes it (R372's deviation): the first offered,
    // the Hourglass, which is killed instead, and the unit is recalled.
    expect(step.state.permanents.hourglass).toBeUndefined();
    expect(step.state.permanents.temp).toMatchObject({ location: { kind: "base", player: "p1" } });
    expect(step.events.some((e) => e.type === "eventReplaced" && e.subject === "temp")).toBe(true);
  });
});

/**
 * A unit doubled by two Lotus Traps: two copies, two sources, so R372 has its
 * controller order them. The answer cannot change the number here (2 becomes 8
 * either way), but the question must be asked and the deal must happen.
 */
const trapped = (extra: { hand?: string[]; cards?: CardInstance[]; p1?: Partial<GameState["players"]["p1"]> } = {}) => {
  const base = makeState({
    p1: { hand: ["trap1", "trap2", ...(extra.hand ?? [])], runePool: RICH, mainDeck: ["d1"], ...extra.p1 },
    p2: { mainDeck: ["d2"] },
    cards: [
      as(lotusTrap, "trap1"),
      as(lotusTrap, "trap2"),
      unit("first", { might: 30 }),
      unit("theirs", { might: 30 }),
      unit("last", { might: 30 }),
      unit("d1"),
      unit("d2"),
      ...(extra.cards ?? []),
    ],
    permanents: [
      { cardId: "first", controller: "p2", location: NORTH },
      { cardId: "theirs", controller: "p2", location: NORTH },
      { cardId: "last", controller: "p2", location: NORTH },
    ],
    battlefields: [["bf-north", "p2"]],
  });
  const one = settle(play(base, "trap1", "p1", { targets: ["theirs"] })).state;
  return settle(play(one, "trap2", "p1", { targets: ["theirs"] })).state;
};

/** Answers as `prefer` says, noting every `orderDamage` question and who it went to. */
const noting = (log: { player: PlayerId; subject: CardId }[], prefer: (options: Action[], state: GameState) => Action | undefined = () => undefined) =>
  (options: Action[], state: GameState) => {
    const prompt = state.pending?.prompt;
    if (prompt?.kind === "orderDamage") log.push({ player: state.pending!.player, subject: prompt.subject });
    return prefer(options, state);
  };

const dealtTo = (events: GameEvent[], id: CardId) =>
  events.flatMap((e) => (e.type === "damageDealt" && e.cardId === id ? [e.amount] : []));

const spellDoing = (id: string, effect: Effect, filters: { type: "unit" }[] = [{ type: "unit" }]): CardInstance => ({
  ...unit(id, { type: "spell" }),
  abilities: [{ kind: "activated", timing: "action", costs: [], effect, ...(filters.length > 0 ? { targeting: { filters } } : {}) }],
});

describe("a step that stops to ask keeps its question (R372)", () => {
  it("eachUnitHere (Firestorm): asked about the doubled unit, and every unit there is dealt to", () => {
    const state = trapped({ hand: ["storm"], cards: [as(firestorm, "storm")] });
    const log: { player: PlayerId; subject: CardId }[] = [];
    const done = settle(play(state, "storm", "p1", { targets: ["bf-north"] }), noting(log)).state;
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(done.permanents.first?.damage).toBe(3);
    expect(done.permanents.theirs?.damage).toBe(12);
    expect(done.permanents.last?.damage).toBe(3);
  });

  it("opponentChose: the option's question is asked, and then the next opponent chooses", () => {
    // Three seats, because the next opponent is what a dropped pause strands.
    // No printed option asks today (Draw, Channel, a Gold), so the option is made here.
    const choice = spellDoing(
      "choice",
      {
        op: "eachOpponentChooses",
        options: [
          { name: "Burn", effect: { op: "eachUnitHere", controller: "enemy", anywhere: true, effect: dealDamage(2, 0) } },
          { name: "Decline", effect: { op: "seq", steps: [] } },
        ],
      },
      [],
    );
    const start = trapped({ hand: ["choice"], cards: [choice] });
    const state: GameState = {
      ...start,
      players: { ...start.players, p3: { ...start.players.p2!, id: "p3", mainDeck: [] } },
      turnOrder: ["p1", "p2", "p3"],
    };
    const log: { player: PlayerId; subject: CardId }[] = [];
    const asked: PlayerId[] = [];
    const done = settle(
      play(state, "choice"),
      noting(log, (options, s) => {
        if (s.pending?.prompt.kind !== "chooseOne") return undefined;
        asked.push(s.pending.player);
        return naming(s.pending.player === "p2" ? "Burn" : "Decline")(options);
      }),
    ).state;
    expect(asked).toEqual(["p2", "p3"]);
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(done.permanents.first?.damage).toBe(2);
    expect(done.permanents.theirs?.damage).toBe(8);
    expect(done.permanents.last?.damage).toBe(2);
  });

  it("Bullet Time: the unit's controller is asked, it takes the damage, and the units after it do too", () => {
    const state = trapped({ hand: ["bullet"], cards: [as(bulletTime, "bullet")] });
    const log: { player: PlayerId; subject: CardId }[] = [];
    const done = settle(
      play(state, "bullet", "p1", { targets: ["bf-north"] }),
      noting(log, (options, s) => (s.pending?.prompt.kind === "chooseOne" ? naming("2")(options) : undefined)),
    ).state;
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(done.permanents.first?.damage).toBe(2);
    expect(done.permanents.theirs?.damage).toBe(8);
    expect(done.permanents.last?.damage).toBe(2);
  });

  it("Twisted Fate's Fury: asked about the chosen unit, then 1 to all the others", () => {
    const start = trapped({ cards: [as(twistedFateGambler, "tf"), runeCard("top", "fury")], p1: { runeDeck: ["top"] } });
    const state: GameState = {
      ...start,
      permanents: { ...start.permanents, tf: { cardId: "tf", controller: "p1", exhausted: false, location: { kind: "base", player: "p1" }, damage: 0 } },
    };
    const log: { player: PlayerId; subject: CardId }[] = [];
    const { events } = settle(
      take(state, { type: "standardMove", playerId: "p1", cardId: "tf", destination: NORTH }),
      noting(log, naming("theirs")),
    );
    expect(log[0]).toEqual({ player: "p2", subject: "theirs" });
    expect(dealtTo(events, "theirs")[0]).toBe(8);
    expect(dealtTo(events, "first")[0]).toBe(1);
    expect(dealtTo(events, "last")[0]).toBe(1);
  });

  it("a 'then' that asks, after a reveal or a banishment from the trash, is asked too", () => {
    const deal: Effect = dealDamage(2, 0);
    const reveal = spellDoing("reveal", { op: "revealTopDrawIf", cardType: "unit", otherwise: { trash: true, then: deal } });
    const banish = spellDoing("banish", { op: "banishFromTrashThen", keepTargets: true, then: deal });
    const state = trapped({
      hand: ["reveal", "banish"],
      cards: [reveal, banish, unit("old"), { ...unit("topSpell"), type: "spell" }],
      p1: { mainDeck: ["topSpell", "d1"], trash: ["old"] },
    });
    const log: { player: PlayerId; subject: CardId }[] = [];
    const revealed = settle(play(state, "reveal", "p1", { targets: ["theirs"] }), noting(log)).state;
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(revealed.permanents.theirs?.damage).toBe(8);
    const banished = settle(play(revealed, "banish", "p1", { targets: ["theirs"] }), noting(log, naming("old"))).state;
    expect(log.length).toBe(2);
    expect(banished.permanents.theirs?.damage).toBe(16);
  });
});

describe("Dancing Grenade counts a hit once the damage is known", () => {
  const TALLY = "grenadeHits:dg";
  it("a paused deal that the replacements bring to 0 is no hit", () => {
    // A Lotus Trap and a Counter Strike on one unit: R372 asks, and in either
    // order the damage is prevented (R438.4: not dealt at all).
    const base = makeState({
      p1: { hand: ["trap", "strike", "dg"], runePool: RICH, mainDeck: ["d1"] },
      cards: [as(lotusTrap, "trap"), as(counterStrike, "strike"), as(dancingGrenade, "dg"), unit("theirs", { might: 9 }), unit("d1")],
      permanents: [{ cardId: "theirs", controller: "p2" }],
    });
    const one = settle(play(base, "trap", "p1", { targets: ["theirs"] })).state;
    const two = settle(play(one, "strike", "p1", { targets: ["theirs"] })).state;
    const log: { player: PlayerId; subject: CardId }[] = [];
    const done = settle(play(two, "dg", "p1", { targets: ["theirs"] }), noting(log)).state;
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(done.permanents.theirs?.damage).toBe(0);
    expect(done.triggeredThisTurn[TALLY]).toBeUndefined();
  });

  it("a paused deal that lands is a hit, and the offer still comes", () => {
    // p2 can pay [A] for the replay; a hit makes it deal 1 more.
    const base = makeState({
      p1: { hand: ["trap1", "trap2", "dg"], runePool: RICH, mainDeck: ["d1"] },
      p2: { runePool: pool({ universalPower: 1 }) },
      cards: [as(lotusTrap, "trap1"), as(lotusTrap, "trap2"), as(dancingGrenade, "dg"), unit("theirs", { might: 99 }), unit("mine", { might: 99 }), unit("d1")],
      permanents: [{ cardId: "theirs", controller: "p2" }, { cardId: "mine" }],
    });
    const one = settle(play(base, "trap1", "p1", { targets: ["theirs"] })).state;
    const two = settle(play(one, "trap2", "p1", { targets: ["theirs"] })).state;
    const log: { player: PlayerId; subject: CardId }[] = [];
    const done = settle(
      play(two, "dg", "p1", { targets: ["theirs"] }),
      // p1 is offered the replay in turn, and declines it.
      noting(log, (options, s) => (s.pending?.prompt.kind === "chooseFromRevealed" ? naming(s.pending.player === "p2" ? "mine" : NO_TARGET)(options) : undefined)),
    ).state;
    expect(log).toEqual([{ player: "p2", subject: "theirs" }]);
    expect(done.permanents.theirs?.damage).toBe(8);
    expect(done.permanents.mine?.damage).toBe(3);
    expect(done.triggeredThisTurn[TALLY]).toBe(2);
  });
});

describe("playBanishedTarget: Baron Nashor under a restriction (R358.3.a, R419.3.c)", () => {
  // p1's Dockside Lock-Up holds Baron, and pays to play him as p1 holds. No
  // printed card forbids every place on that turn, so the aura is made here.
  const board = (forbidden: boolean) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"], banished: ["baron"] },
      cards: [
        as(docksideLockUp, "lock"),
        as(baronNashor, "baron"),
        unit("guard", { might: 2 }),
        unit("warden", forbidden ? { abilities: [{ kind: "restrictionAura", what: "play", affects: "enemy" }] } : {}),
        unit("d1"),
        unit("d2"),
        unit("d3"),
        unit("d4"),
      ],
      permanents: [{ cardId: "lock", location: NORTH }, { cardId: "guard", location: NORTH }, { cardId: "warden", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
      permanents: { ...base.permanents, lock: { ...base.permanents.lock!, banishedWith: ["baron"] } },
    };
    return settle(take(state, { type: "endTurn", playerId: "p2" }), naming("bf-north"));
  };

  it("forbidden everywhere, he stays banished", () => {
    const done = board(true);
    expect(done.state.permanents.lock).toBeUndefined();
    expect(done.state.permanents.baron).toBeUndefined();
    expect(seatOf(done.state, "p2").banished).toEqual(["baron"]);
    expect(done.events.some((e) => e.type === "battlefieldCreated" || e.type === "unitPlayed")).toBe(false);
  });

  it("with no restriction he is played to the Baron Pit, as before", () => {
    const done = board(false);
    expect(done.state.permanents.baron?.controller).toBe("p1");
    expect(seatOf(done.state, "p2").banished).toEqual([]);
    expect(done.events.some((e) => e.type === "battlefieldCreated")).toBe(true);
  });
});

describe("playRevealedHere: a revealed card that has left the Main Deck", () => {
  it("is not banished into a second zone, and no permission is given for it", () => {
    // The prompt may be funded (R444.2.c), so abilities run while it is open.
    // No printed one moves a card out of the deck: the board is edited here.
    const zap = unit("zap", { type: "spell" });
    const state = makeState({
      p1: { mainDeck: ["zap", "other", "d1"] },
      p2: { mainDeck: ["d2"] },
      cards: [as(rekSaiSwarmQueen, "rek"), zap, unit("foe", { might: 9 }), unit("other"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "rek" }, { cardId: "foe", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    let now = take(state, { type: "standardMove", playerId: "p1", cardId: "rek", destination: NORTH }).state;
    for (let guard = 0; guard < 30 && now.pending?.prompt.kind !== "chooseFromRevealed"; guard += 1) {
      const options = now.pending === null ? [] : legalActions(now, now.pending.player).filter((a) => a.type === "decide");
      const next: Action | undefined =
        now.pending !== null
          ? (options.find((a) => a.type === "decide" && a.perform === true) ?? options[0])
          : now.chain.length > 0 && now.priority !== null
            ? { type: "passPriority", playerId: now.priority }
            : undefined;
      if (next === undefined) break;
      now = take(now, next).state;
    }
    expect(now.pending?.prompt).toMatchObject({ kind: "chooseFromRevealed", mayFund: true });
    const seat = seatOf(now, "p1");
    const left: GameState = {
      ...now,
      players: { ...now.players, p1: { ...seat, mainDeck: seat.mainDeck.filter((id) => id !== "zap"), hand: [...seat.hand, "zap"] } },
    };
    const options = legalActions(left, "p1").filter((a) => a.type === "decide");
    const done = take(left, naming("zap")(options)!).state;
    const after = seatOf(done, "p1");
    expect(after.hand).toEqual(["zap"]);
    expect(after.banished).toEqual([]);
    expect(done.modifiers.some((m) => m.modification.op === "playFromBanishment")).toBe(false);
    expect(after.mainDeck).toEqual(["d1", "other"]);
  });
});

describe("R651.3: a player who concedes names nothing that is still to come", () => {
  /** Three seats on p1's turn, with whatever the test adds. */
  const table = (extra: Partial<GameState> = {}): GameState => ({
    ...makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      p3: { mainDeck: ["d5", "d6"] },
      cards: ["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => unit(id)),
    }),
    ...extra,
  });

  it("an Additional Turn queued for them is dropped (R652.5.a.1)", () => {
    const left = take(table({ extraTurns: ["p2"] }), { type: "concede", playerId: "p2" }).state;
    expect(left.extraTurns).toEqual([]);
    const next = settle(take(left, { type: "endTurn", playerId: "p1" })).state;
    expect(next.turn.player).toBe("p3");
  });

  it("another player's Additional Turn stays in the queue", () => {
    const left = take(table({ extraTurns: ["p2", "p1"] }), { type: "concede", playerId: "p2" }).state;
    expect(left.extraTurns).toEqual(["p1"]);
    expect(settle(take(left, { type: "endTurn", playerId: "p1" })).state.turn.player).toBe("p1");
  });

  it("the Turn Order resuming at them resumes at the next seat", () => {
    const left = take(table({ extraTurns: [], resumeAfterExtraTurns: "p2" }), { type: "concede", playerId: "p2" }).state;
    expect(left.resumeAfterExtraTurns).toBe("p3");
    expect(settle(take(left, { type: "endTurn", playerId: "p1" })).state.turn.player).toBe("p3");
  });

  it("a battlefield they contested and had a showdown staged at is no longer contested", () => {
    // A contest waits while the chain resolves (`openStagedShowdown`), so it
    // can outlast them. Opened afterwards, the showdown's focus would be theirs.
    const base = makeState({
      p1: { hand: ["ping"], runePool: RICH, mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      p3: { mainDeck: ["d5", "d6"] },
      cards: [...["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => unit(id)), unit("mine", { might: 2 }), unit("theirs", { might: 2 }), { ...unit("ping"), type: "spell" as const, abilities: [] }],
      permanents: [{ cardId: "mine", location: NORTH }, { cardId: "theirs", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const contested: GameState = {
      ...base,
      battlefields: { "bf-north": { ...base.battlefields["bf-north"]!, contestedBy: "p2" } },
    };
    const left = take(contested, { type: "concede", playerId: "p2" }).state;
    expect(left.battlefields["bf-north"]?.contestedBy).toBeNull();
    const after = settle(play(left, "ping")).state;
    expect(after.showdown).toBeNull();
    expect(after.battlefields["bf-north"]?.controller).toBe("p1");
  });

  it("an open showdown they attacked in closes without them (R652.5.b)", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      p3: { mainDeck: ["d5", "d6"] },
      cards: [...["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => unit(id)), unit("mine", { might: 2 }), unit("theirs", { might: 2 })],
      permanents: [{ cardId: "mine", location: NORTH }, { cardId: "theirs", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const moved = take(state, { type: "standardMove", playerId: "p2", cardId: "theirs", destination: NORTH }).state;
    expect(moved.showdown?.attacker).toBe("p2");
    const left = settle(take(moved, { type: "concede", playerId: "p2" })).state;
    expect(left.showdown).toBeNull();
    expect(left.battlefields["bf-north"]).toMatchObject({ controller: "p1", contestedBy: null });
    expect(left.turnOrder).toEqual(["p1", "p3"]);
  });

  it("a battlefield they controlled is controlled by nobody (R190.6.d)", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      p3: { mainDeck: ["d5", "d6"] },
      cards: [...["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => unit(id)), unit("theirs", { might: 2 })],
      permanents: [{ cardId: "theirs", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const left = take(base, { type: "concede", playerId: "p2" }).state;
    expect(left.battlefields["bf-north"]?.controller).toBeNull();
  });
});

describe("two damage shields that came to share an id (R438.3)", () => {
  it("each Prevent Value is reduced by what it prevented, and no other", () => {
    // Counter Strike and a Ki Barrier make ids 0 and 1. The Counter Strike is
    // spent, so the list is one long and the next Ki Barrier is id 1 again.
    const base = makeState({
      p1: { hand: ["strike", "seven1", "seven2", "ping1", "ping2", "big"], runePool: RICH, mainDeck: ["d1", "d2"] },
      cards: [
        as(counterStrike, "strike"),
        as(kiBarrier, "seven1"),
        as(kiBarrier, "seven2"),
        spellDoing("ping1", dealDamage(1, 0)),
        spellDoing("ping2", dealDamage(1, 0)),
        spellDoing("big", dealDamage(13, 0)),
        unit("theirs", { might: 99 }),
        unit("d1"),
        unit("d2"),
      ],
      permanents: [{ cardId: "theirs", controller: "p2" }],
    });
    const on = (state: GameState, id: string, order: CardId[] = []) =>
      settle(play(state, id, "p1", { targets: ["theirs"] }), (options) =>
        options.find((a) => a.type === "decide" && a.targets?.join() === order.join()),
      ).state;
    let state = on(on(base, "strike"), "seven1");
    state = on(state, "ping1", ["strike", "seven1"]);
    state = on(state, "seven2");
    expect(state.damageReplacements.map((entry) => entry.id)).toEqual(["prevent-1-theirs", "prevent-1-theirs"]);
    state = on(state, "ping2", ["seven1", "seven2"]);
    expect(state.damageReplacements.map((entry) => entry.op)).toEqual([
      { kind: "prevent", amount: 6 },
      { kind: "prevent", amount: 7 },
    ]);
    state = on(state, "big", ["seven1", "seven2"]);
    expect(state.permanents.theirs?.damage).toBe(0);
    expect(state.damageReplacements).toEqual([]);
  });
});

describe("a dead unit's triggers watch its own death, not its batch (R383.2.c.2, R383.2.c.3)", () => {
  // R383.2.c.2's own example: Viktor, Leader and another unit dying in one cleanup.
  const board = (might: number) =>
    makeState({
      p1: { hand: ["storm"], runePool: RICH, mainDeck: ["d1"] },
      p2: { mainDeck: ["d2"] },
      cards: [as(firestorm, "storm"), { ...viktorLeader, id: "viktor", might }, unit("ally", { might: 3 }), unit("d1"), unit("d2")],
      permanents: [
        { cardId: "viktor", controller: "p2", location: NORTH },
        { cardId: "ally", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"]],
    });
  const recruits = (state: GameState) => Object.values(state.permanents).filter((p) => state.cards[p.cardId]?.name === "Recruit");

  it("Viktor dying with the other unit plays no Recruit", () => {
    const { state: done, events } = settle(play(board(3), "storm", "p1", { targets: ["bf-north"] }));
    expect(done.permanents.viktor).toBeUndefined();
    expect(done.permanents.ally).toBeUndefined();
    expect(recruits(done)).toEqual([]);
    expect(events.some((e) => e.type === "abilityTriggered" && e.cardId === "viktor")).toBe(false);
  });

  it("Viktor surviving the other unit does", () => {
    const done = settle(play(board(9), "storm", "p1", { targets: ["bf-north"] })).state;
    expect(done.permanents.viktor).toBeDefined();
    expect(recruits(done)).toHaveLength(1);
  });

  it("a trigger on some other event in the same scan does not fire from the dead unit", () => {
    // "When you play a spell" on the unit that the spell's own resolution kills:
    // R420.4.a waits for the end of that resolution, so it is gone by then.
    const watcher = unit("watcher", {
      might: 1,
      abilities: [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly" }, effect: { op: "draw", count: 1 } }],
    });
    const state = makeState({
      p1: { hand: ["ping"], runePool: RICH, mainDeck: ["d1", "d2"] },
      cards: [spellDoing("ping", { op: "kill", targetIndex: 0 }), watcher, unit("d1"), unit("d2")],
      permanents: [{ cardId: "watcher" }],
    });
    const { state: done, events } = settle(play(state, "ping", "p1", { targets: ["watcher"] }));
    expect(events.filter((e) => e.type === "abilityTriggered" && e.cardId === "watcher")).toHaveLength(0);
    expect(done.permanents.watcher).toBeUndefined();
  });
});

describe("a price paid mid-effect combines the pool with the runes (R357.1, R357.1.a)", () => {
  const swap = spellDoing("swap", { op: "swapLocations", targetIndex: 0, otherIndex: 1 }, [{ type: "unit" }, { type: "unit" }]);
  // p2's move through Gravity Field's [1][A]: `payNow`, in the middle of a swap.
  const gravity = (p2: Partial<GameState["players"]["p2"]>, runes: { id: string; exhausted: boolean }[]) => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"], hand: ["swap"], runes: runes.map((r) => r.id), ...p2 },
      cards: [as(gravityField, "gf"), swap, unit("r1"), unit("own"), unit("d1"), unit("d2"), unit("d3"), unit("d4"), ...runes.map((r) => runeCard(r.id, "mind"))],
      permanents: [{ cardId: "gf", location: NORTH }, { cardId: "own", location: NORTH }, { cardId: "r1", controller: "p2" }],
      battlefields: [["bf-north", "p1"]],
    });
    return {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
      runes: Object.fromEntries(runes.map((r) => [r.id, { cardId: r.id, domain: "mind" as const, exhausted: r.exhausted }])),
    } as GameState;
  };
  const cast = (state: GameState) => settle(play(state, "swap", "p2", { targets: ["r1", "own"] })).state;
  const energy = (state: GameState, id: PlayerId) => seatOf(state, id).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);

  it("[1] in the pool pays the Energy and an exhausted rune is recycled for the [A]", () => {
    const done = cast(gravity({ runePool: pool({ energy: 1 }) }, [{ id: "rr", exhausted: true }]));
    expect(done.permanents.r1?.location).toEqual(NORTH);
    expect(energy(done, "p2")).toBe(0);
    expect(seatOf(done, "p2").runes).toEqual([]);
    expect(seatOf(done, "p2").runeDeck).toEqual(["rr"]);
  });

  it("what floats in the pool is spent before a ready rune is touched", () => {
    const done = cast(gravity({ runePool: pool({ energy: 1 }) }, [{ id: "rr", exhausted: false }, { id: "keep", exhausted: false }]));
    expect(done.permanents.r1?.location).toEqual(NORTH);
    expect(energy(done, "p2")).toBe(0);
    // The [A] takes one rune; the Energy was already there, so the other stays ready.
    expect(seatOf(done, "p2").runes).toHaveLength(1);
    expect(done.runes[seatOf(done, "p2").runes[0]!]?.exhausted).toBe(false);
  });

  it("nothing is taken when the two together still fall short", () => {
    const state = gravity({ runePool: pool({ energy: 1 }) }, []);
    const done = cast(state);
    expect(done.permanents.r1?.location).toEqual({ kind: "base", player: "p2" });
    expect(energy(done, "p2")).toBe(1);
  });

  it("a trigger's 'you may pay [2]': [1] in the pool and one ready rune pay it", () => {
    // Asked because `triggerCostPayable` already adds the two together; then
    // the payment read the pool alone or the runes alone, and declined.
    const payer = unit("payer", {
      abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, optional: true, costs: [{ kind: "pay", cost: cost({ energy: 2 }) }], effect: { op: "draw", count: 1 } }],
    });
    const base = makeState({
      p1: { hand: ["payer"], mainDeck: ["d1", "d2"], runes: ["rr"], runePool: pool({ energy: 1 }) },
      cards: [payer, unit("d1"), unit("d2"), runeCard("rr", "mind")],
    });
    const state: GameState = { ...base, runes: { rr: { cardId: "rr", domain: "mind", exhausted: false } } };
    const yes = (options: Action[]) => options.find((a) => a.type === "decide" && a.perform === true);
    const { state: done, events } = settle(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "payer", destination: { kind: "base", player: "p1" } }), yes);
    expect(events.some((e) => e.type === "abilityDeclined")).toBe(false);
    expect(seatOf(done, "p1").hand).toEqual(["d1"]);
    expect(energy(done, "p1")).toBe(0);
    expect(done.runes.rr?.exhausted).toBe(true);
  });
});

describe("two grants waiting on the same next play both land on it (R392, R356.4.d.1)", () => {
  it("two Ravenborn Tomes: the next spell deals 2 Bonus Damage, the one after none", () => {
    const state = makeState({
      p1: { hand: ["one", "two"], runePool: RICH, mainDeck: ["d1"] },
      cards: [as(ravenbornTome, "tome1"), as(ravenbornTome, "tome2"), spellDoing("one", dealDamage(1, 0)), spellDoing("two", dealDamage(1, 0)), unit("theirs", { might: 99 }), unit("d1")],
      permanents: [{ cardId: "tome1" }, { cardId: "tome2" }, { cardId: "theirs", controller: "p2" }],
    });
    const exhaust = (from: GameState, id: string) => settle(take(from, { type: "activateAbility", playerId: "p1", sourceId: id, abilityIndex: 0 })).state;
    const armed = exhaust(exhaust(state, "tome1"), "tome2");
    const first = settle(play(armed, "one", "p1", { targets: ["theirs"] })).state;
    expect(first.permanents.theirs?.damage).toBe(3);
    const second = settle(play(first, "two", "p1", { targets: ["theirs"] })).state;
    expect(second.permanents.theirs?.damage).toBe(4);
  });

  it("two Astral Herons: the next card costs [4][A][A][A][A] less, and the one after full price", () => {
    const priced = (id: string) => ({ ...spellDoing(id, { op: "seq", steps: [] }, []), cost: { energy: 5, power: {}, anyPower: 5 } });
    const state = makeState({
      p1: { hand: ["free", "next", "after"], runePool: pool({ energy: 1, universalPower: 1 }), mainDeck: ["d1"] },
      cards: [as(astralHeron, "heron1"), as(astralHeron, "heron2"), spellDoing("free", { op: "seq", steps: [] }, []), priced("next"), priced("after"), unit("d1")],
      permanents: [{ cardId: "heron1", location: NORTH }, { cardId: "heron2", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    const waiting = settle(play(state, "free")).state;
    expect(waiting.pendingDiscounts).toHaveLength(2);
    const paid = settle(play(waiting, "next")).state;
    expect(seatOf(paid, "p1").trash).toContain("next");
    expect(paid.pendingDiscounts).toEqual([]);
    expect(paid.players.p1!.runePool.buckets.every((b) => b.energy === 0 && b.universalPower === 0)).toBe(true);
    expect(applyAction({ ...paid, players: { ...paid.players, p1: { ...paid.players.p1!, runePool: pool({ energy: 1, universalPower: 1 }) } } }, { type: "playSpell", playerId: "p1", cardId: "after" }).ok).toBe(false);
  });

  it("a discount for a different type keeps waiting", () => {
    const state = makeState({
      p1: { hand: ["play"], runePool: RICH, mainDeck: ["d1"] },
      cards: [spellDoing("play", { op: "seq", steps: [] }, []), unit("d1")],
    });
    const waiting: GameState = {
      ...state,
      pendingDiscounts: [
        { player: "p1", reduce: cost({ energy: 1 }), cardType: "unit" },
        { player: "p1", reduce: cost({ energy: 1 }), cardType: "spell" },
      ],
    };
    const done = settle(play(waiting, "play")).state;
    expect(done.pendingDiscounts).toEqual([{ player: "p1", reduce: cost({ energy: 1 }), cardType: "unit" }]);
  });
});

describe("Deflect tax on a trigger that does not finalize (R383.3.b.1, R809.1.c)", () => {
  it("a trigger declined for its own cost keeps nothing of the tax", () => {
    // "When you play me, pay [1]: stun an enemy unit", choosing a Deflecting
    // unit. The [A] for Deflect is there, the [1] is not, so it never finalizes.
    const trigger = unit("trigger", {
      abilities: [
        {
          kind: "triggered",
          trigger: { on: "unitPlayed", subject: "self" },
          targeting: { filters: [{ type: "unit", controller: "enemy" }] },
          costs: [{ kind: "pay", cost: cost({ energy: 1 }) }],
          effect: { op: "stun", targetIndex: 0 },
        },
      ],
    });
    const state = makeState({
      p1: { hand: ["trigger"], runePool: pool({ universalPower: 1 }), mainDeck: ["d1"] },
      cards: [trigger, unit("shielded", { might: 3, keywords: ["deflect"] }), unit("d1")],
      permanents: [{ cardId: "shielded", controller: "p2" }],
    });
    const { state: done, events } = settle(
      take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "trigger", destination: { kind: "base", player: "p1" } }),
      naming("shielded"),
    );
    expect(events.some((e) => e.type === "abilityDeclined" && e.cardId === "trigger")).toBe(true);
    expect(done.permanents.shielded?.stunned).toBeUndefined();
    expect(seatOf(done, "p1").runePool.buckets.reduce((sum, b) => sum + b.universalPower, 0)).toBe(1);
  });
});

describe("activateAbility with more cost answers than choosing costs (R355.1)", () => {
  it("is refused, as a play is", () => {
    const gear = unit("gear", { type: "gear", abilities: [{ kind: "activated", timing: "action", costs: [{ kind: "exhaustSelf" }], effect: { op: "draw", count: 1 } }] });
    const state = makeState({ p1: { mainDeck: ["d1"] }, cards: [gear, unit("d1")], permanents: [{ cardId: "gear" }] });
    const activate = (extra: Partial<Extract<Action, { type: "activateAbility" }>>) =>
      applyAction(state, { type: "activateAbility", playerId: "p1", sourceId: "gear", abilityIndex: 0, ...extra });
    expect(activate({}).ok).toBe(true);
    const surplus = activate({ costChoices: [["d1"]] });
    expect(surplus.ok).toBe(false);
    if (!surplus.ok) expect(surplus.reason).toBe("wrongCostChoiceCount");
  });
});

describe("a 'this combat' damage replacement ending is reported (R466.7.c)", () => {
  it("modifiersExpired, as the Expiration Step reports either kind", () => {
    // No printed card makes one: the replacement is put on the board by hand.
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["d2"] },
      cards: [unit("raider", { might: 3 }), unit("guard", { might: 1 }), unit("d1"), unit("d2")],
      permanents: [{ cardId: "raider" }, { cardId: "guard", controller: "p2", location: NORTH }],
      battlefields: [["bf-north", "p2"]],
    });
    const state: GameState = {
      ...base,
      damageReplacements: [{ id: "scale-0-raider", sourceId: "guard", targetId: "raider", from: "any", op: { kind: "scale", factor: 1 }, duration: "thisCombat" }],
    };
    const { state: done, events } = settle(take(state, { type: "standardMove", playerId: "p1", cardId: "raider", destination: NORTH }));
    expect(done.damageReplacements).toEqual([]);
    expect(events.some((e) => e.type === "modifiersExpired" && e.duration === "thisCombat")).toBe(true);
  });
});

describe("Threshold of the Gray pays the attacker and defender", () => {
  it("in a three-player game, p2 attacking p3 pays p2 and p3 and not p1", () => {
    const base = makeState({
      p1: { mainDeck: ["d1", "d2"] },
      p2: { mainDeck: ["d3", "d4"] },
      p3: { mainDeck: ["d5", "d6"] },
      cards: [{ ...thresholdOfTheGray, id: "bf-north" }, unit("raider", { might: 3 }), unit("guard", { might: 1 }), ...["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => unit(id))],
      permanents: [{ cardId: "raider", controller: "p2" }, { cardId: "guard", controller: "p3", location: NORTH }],
      battlefields: [["bf-north", "p3"]],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const { state: moved, events } = take(state, { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH });
    const paid = events.flatMap((e) => (e.type === "energyAdded" ? [e.playerId] : []));
    expect(paid).toEqual(["p2", "p3"]);
    const energy = (id: PlayerId) => seatOf(moved, id).runePool.buckets.reduce((sum, b) => sum + b.energy, 0);
    expect([energy("p1"), energy("p2"), energy("p3")]).toEqual([0, 1, 1]);
  });
});

describe("a burn out's point and Tianna Crownguard (R432.2.c, R432.3.b)", () => {
  const board = (who: PlayerId, count: number, trash: string[]) => {
    const seat = { mainDeck: [], trash, hand: ["draw"], runePool: RICH };
    const base = makeState({
      p1: who === "p1" ? seat : { mainDeck: ["d1"] },
      p2: who === "p2" ? seat : { mainDeck: ["d1"] },
      cards: [as(tiannaCrownguard, "tianna"), spellDoing("draw", { op: "draw", count }, []), unit("old"), unit("older"), unit("d1")],
      permanents: [{ cardId: "tianna", location: NORTH }],
      battlefields: [["bf-north", "p1"]],
    });
    return { ...base, turn: { player: who, phase: "main" as const, number: who === "p1" ? 1 : 2 } } as GameState;
  };

  it("her controller burning out gives the opponent no point, and the draw completes", () => {
    const { state: done, events } = settle(play(board("p1", 1, ["old"]), "draw"));
    expect(events.some((e) => e.type === "burnedOut")).toBe(true);
    expect(seatOf(done, "p2").points).toBe(0);
    expect(seatOf(done, "p1").hand).toEqual(["old"]);
  });

  it("her opponent burning out still gives her controller the point", () => {
    expect(seatOf(settle(play(board("p2", 1, ["old"]), "draw", "p2")).state, "p1").points).toBe(1);
  });

  it("a second burn out in sequence cannot be prevented", () => {
    // Draw 2 with one card in the trash: burn out, draw it, burn out again.
    const { state: done, events } = settle(play(board("p1", 2, ["old"]), "draw"));
    expect(events.filter((e) => e.type === "burnedOut")).toHaveLength(2);
    expect(seatOf(done, "p2").points).toBe(1);
  });
});
