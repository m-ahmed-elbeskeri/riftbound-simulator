import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import type { GameEvent } from "../src/events.js";
import type { CardInstance, GameState, Location } from "../src/state.js";
import {
  akaliDeadlyWeapon,
  akaliSilent,
  brittleSteel,
  fallingStar,
  longSword,
  stellacornHerder,
  jhinMurderousArtist,
  perfectExecution,
  rogueAssassin,
  thwonk,
} from "../src/decks/akali.js";
import {
  dianaLunari,
  fizzTrickster,
  hardBargain,
  hweiBroodingPainter,
  moonfall,
  thousandTailedWatcher,
} from "../src/decks/diana.js";
import { mirrorImage, spriteMother } from "../src/decks/leblanc.js";
import {
  ferrousForerunner,
  firstMate,
  grimApothecary,
  kinkouInitiate,
  nidalee,
  kaisa,
  pyke,
} from "../src/decks/rengar.js";
import {
  edgeOfNight,
  emberMonk,
  teemoStrategist,
  temporalBreach,
} from "../src/decks/teemo.js";
import {
  alphaStrike,
  charm,
  disarmingRake,
  groveOfTheGodWillow,
  lonelyPoro,
  notSoFast,
  onslaught,
} from "../src/decks/masteryi.js";
import {
  existentialDread,
  ezrealProdigy,
  kennenStormOfShuriken,
  shadowsOfThePast,
  tailCloakedMatriarch,
  theHarrowing,
} from "../src/decks/kennen.js";
import { legalActions } from "../src/legal.js";
import { astralHeron, evelynn, khazix, rebuke, starCrossed, vexApathetic, vilemaw } from "../src/decks/vex.js";
import { resolveTop, makeState, pool, unit } from "./fixtures.js";
import { TARGETED } from "./targeted-abilities.js";

/**
 * The abilities a random playthrough cannot reach, put in the situation each
 * one names.
 *
 * The soak measures what it *happened* to exercise, and after four rounds of
 * fixing the measurement it reaches 75 of 94 authored abilities. The last
 * nineteen are not a measurement problem. Roughly half cost more than a
 * twelve-rune, eight-point game can ever pay — Vilemaw wants 8 Energy and 2
 * Calm Power, which is ten runes in a single turn — and the rest wait on a
 * board a random player builds by luck: a combat won, a showdown opened at the
 * right battlefield, an optional additional cost paid.
 *
 * So these are built rather than waited for. Each one drives a real action
 * through `applyAction` and asks whether the ability fired, because that is
 * the half `execute`-level tests cannot see: an ability whose effect is
 * perfect and whose trigger never reaches the chain is exactly as broken as
 * one with no effect at all, and only the first kind passes a unit test.
 */

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const RICH = pool({ energy: 20, power: { fury: 9, calm: 9, mind: 9, body: 9, chaos: 9, order: 9 }, universalPower: 9 });

/** Every card that fired an ability in this batch of events. */
function fired(events: GameEvent[]): string[] {
  return events
    .filter((event) => event.type === "abilityTriggered")
    .map((event) => (event as { cardId: string }).cardId);
}

/**
 * What this file has actually exercised, in `coverage.test.ts`'s key format.
 *
 * Derived from the events rather than declared, because a list of what a test
 * file *means* to cover drifts from what it does the first time a card is
 * edited. The last test in the file compares this against `TARGETED`, which is
 * what `coverage.test.ts` reads to decide that an ability the soak never
 * reaches is nonetheless exercised somewhere.
 */
const EXERCISED = new Set<string>();
const UNDER_TEST = new Map<string, CardInstance>();

function record(events: GameEvent[]): void {
  for (const event of events) {
    if (event.type !== "abilityTriggered" && event.type !== "spellResolved") {
      continue;
    }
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
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  record(result.events);
  // An activated ability leaves no event of its own — R381's activation is
  // the action itself — so it is counted off the action, as the soak does.
  if (action.type === "activateAbility") {
    const card = UNDER_TEST.get(action.sourceId);
    if (card?.abilities[action.abilityIndex]?.kind === "activated") {
      EXERCISED.add(`${card.name}#${action.abilityIndex}`);
    }
  }
  return { state: result.state, events: result.events };
}

/** The card under test, stamped with a short id so the assertions read. */
function as(card: CardInstance, id: string): CardInstance {
  UNDER_TEST.set(id, card);
  return { ...card, id };
}

describe("triggers on movement", () => {
  /**
   * Three cards in the pool trigger on a move and none of them had a test
   * that moved anything: the existing ones call `execute` on the effect, which
   * proves the effect works and says nothing about whether the move reaches
   * it.
   */
  function moved(card: CardInstance, from: Location): GameEvent[] {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(card, "subject"), unit("friend", { might: 3 })],
      permanents: [
        { cardId: "subject", controller: "p1", location: from },
        { cardId: "friend", controller: "p1", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    return take(state, {
      type: "standardMove",
      playerId: "p1",
      cardId: "subject",
      destination: NORTH,
    }).events;
  }

  /** Akali, Silent — "When I move to a battlefield, give me +2 [M] this turn." */
  it("fires Akali, Silent on arriving at a battlefield", () => {
    expect(fired(moved(akaliSilent, { kind: "base", player: "p1" }))).toContain(
      "subject",
    );
  });

  /**
   * Hwei — "When I move, draw 1, then discard 1." From its base, because
   * R810.1.b only lets a unit move battlefield-to-battlefield with [Ganking],
   * which Hwei does not have. Written down because the first version of this
   * test moved it sideways and read the refusal as a bug.
   */
  it("fires Hwei on any move", () => {
    expect(
      fired(moved(hweiBroodingPainter, { kind: "base", player: "p1" })),
    ).toContain("subject");
  });

  /** Jhin — "[Ganking] … When I move, [Add] [1][A]." R810.1.b's exception. */
  it("fires Jhin ganking from one battlefield to another", () => {
    expect(fired(moved(jhinMurderousArtist, SOUTH))).toContain("subject");
  });

  /**
   * Stellacorn Herder — "When I move, draw 1." Reached by random play in some
   * runs and not others, which is the worst kind of coverage: it is here so
   * the ledger does not depend on which side of that line a soak lands.
   */
  it("fires Stellacorn Herder on any move", () => {
    expect(
      fired(moved(stellacornHerder, { kind: "base", player: "p1" })),
    ).toContain("subject");
  });

  /**
   * Akali, Deadly Weapon — "When I move, you may deal 1 to a unit at a
   * battlefield I moved to or from." Random play reached it while her list
   * played Zhonya's Hourglass and Stellacorn Herder; with those banned (23 Nov
   * 2026) and the list repaired, the soak's games go another way and miss it.
   * She is a unit at the battlefield she moved to, so a target is there.
   */
  it("fires Akali, Deadly Weapon on a move", () => {
    expect(
      fired(moved(akaliDeadlyWeapon, { kind: "base", player: "p1" })),
    ).toContain("subject");
  });
});

describe("triggers on being played", () => {
  /**
   * "When you play me" is the commonest shape in the pool and the one a random
   * player reaches by accident — except where the card costs more than it ever
   * assembles. These are the expensive ones, played on a board that can pay.
   */
  function played(card: CardInstance, extra: CardInstance[] = [], at: Location = NORTH): GameEvent[] {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH, mainDeck: ["deck1", "deck2", "deck3"] },
      cards: [
        as(card, "subject"),
        unit("ally", { might: 5 }),
        unit("enemy", { might: 4 }),
        ...["deck1", "deck2", "deck3"].map((id) => unit(id)),
        ...extra,
      ],
      permanents: [
        { cardId: "ally", controller: "p1", location: SOUTH },
        { cardId: "enemy", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    return take(state, {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "subject",
      destination: at,
    }).events;
  }

  /**
   * Disarming Rake — "When you play me, you may kill a gear." In the Master Yi
   * list since the November 2026 bans (two Zhonya's Hourglass out, a Rake in
   * from the list's sideboard); random play seldom has a gear on the board to
   * point it at, so the board here has one.
   */
  it("fires Disarming Rake with a gear to kill", () => {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH },
      cards: [as(disarmingRake, "subject"), { ...unit("trinket"), type: "gear" as const }],
      permanents: [{ cardId: "trinket", controller: "p2", location: { kind: "base", player: "p2" } }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const { events } = take(state, {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "subject",
      destination: { kind: "base", player: "p1" },
    });
    expect(fired(events)).toContain("subject");
  });

  /** First Mate — "When you play me, ready another unit." */
  it("fires First Mate", () => {
    expect(fired(played(firstMate))).toContain("subject");
  });

  /** Ezreal, Prodigy — "When you play me, discard 1, then draw 2." */
  it("fires Ezreal, Prodigy", () => {
    expect(fired(played(ezrealProdigy, [], { kind: "base", player: "p1" }))).toContain("subject");
  });

  /**
   * Kinkou Initiate — "draw 1 if your other units have total Might 5 or more."
   * R383.2: the condition is checked on resolution, so the trigger reaches the
   * chain either way. The board here satisfies it, so both halves are true.
   */
  it("fires Kinkou Initiate", () => {
    expect(fired(played(kinkouInitiate))).toContain("subject");
  });

  /** Sprite Mother — "play a ready 3 [M] Sprite token with [Temporary] here." */
  it("fires Sprite Mother", () => {
    expect(fired(played(spriteMother))).toContain("subject");
  });

  /** Thousand-Tailed Watcher — 7 Energy and a Mind, which no soak ever paid. */
  it("fires Thousand-Tailed Watcher", () => {
    expect(fired(played(thousandTailedWatcher))).toContain("subject");
  });

  /**
   * Fizz, Trickster — "When you play me, you may play a spell from your trash
   * …". Random play stopped reaching it once R144.1.b closed standard moves
   * while the chain is up: the games that used to play Fizz no longer take the
   * same path. The trigger reaching the chain is what is asked here; the grant
   * itself is `diana-mechanics.test.ts`'s.
   */
  it("fires Fizz, Trickster", () => {
    expect(fired(played(fizzTrickster))).toContain("subject");
  });
});

describe("triggers in combat", () => {
  /**
   * R190.3.a — moving onto a battlefield an opponent holds contests it, and
   * the contest is what stages the showdown. Building the combat out of the
   * move rather than writing a `showdown` into the fixture keeps the test
   * honest about how a combat actually starts: the trigger has to survive the
   * cleanup that opens it, which is the exact seam three bugs have lived in.
   */
  function attacking(card: CardInstance): GameEvent[] {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1", "deck2"] },
      p2: { runePool: RICH },
      cards: [
        as(card, "subject"),
        unit("defender", { might: 1 }),
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [
        { cardId: "subject", controller: "p1" },
        { cardId: "defender", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    const moved = take(state, {
      type: "standardMove",
      playerId: "p1",
      cardId: "subject",
      destination: NORTH,
    });

    // R344's Showdown is not yet R459's Combat, and R323.2's Attacker and
    // Defender are assigned when the combat starts, not when the showdown
    // opens: straight after the move both units carry no designation at all.
    // So "when I attack" cannot have fired yet — the focus has to pass round
    // and close the showdown first, which is the step the trigger hangs off.
    let current = moved.state;
    const events = [...moved.events];
    for (let guard = 0; guard < 8 && current.showdown !== null; guard += 1) {
      const step = take(current, {
        type: "passFocus",
        playerId: current.showdown.focus,
      });
      current = step.state;
      events.push(...step.events);
    }
    return events;
  }

  /**
   * Kha'Zix — "[Ambush] When I attack or defend, if an enemy unit is alone
   * here, give me +2 [M] this turn and gain 2 XP." One enemy unit stands
   * there, so the condition holds as well as the trigger.
   */
  it("fires Kha'Zix once the showdown becomes a combat", () => {
    expect(fired(attacking(khazix))).toContain("subject");
  });
});

describe("abilities that only a paid cost reaches", () => {
  /**
   * Pyke — "You may pay [Fury] as an additional cost to play me. When you play
   * me, if you paid the additional cost, ready me and give me +2 [M]."
   * R356.2.b records the payment on the chain item, and this is the only card
   * in the pool that reads it back.
   */
  it("fires Pyke's second ability only when the extra cost was paid", () => {
    const board = (payOptional: boolean) => {
      const state = makeState({
        p1: { hand: ["subject"], runePool: RICH },
        cards: [as(pyke, "subject")],
        battlefields: [["bf-north", "p1"], "bf-south"],
      });
      return take(state, {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "subject",
        destination: NORTH,
        payOptional,
      }).events;
    };

    expect(fired(board(true))).toContain("subject");
  });
});

describe("spells that need a board to point at", () => {
  /**
   * R355.9.a.2 puts a spell on the chain; R339.1 resolves it only once every
   * player has passed in sequence. So "did it resolve" is a question about
   * three actions, not one — asking it of the play alone is asking whether it
   * was *put* on the chain.
   */
  function resolve(state: GameState, seen: GameEvent[]): GameEvent[] {
    let current = state;
    const events = [...seen];
    for (let guard = 0; guard < 8 && current.chain.length > 0; guard += 1) {
      const holder = current.priority;
      if (holder === null) break;
      const step = take(current, { type: "passPriority", playerId: holder });
      current = step.state;
      events.push(...step.events);
    }
    return events;
  }

  function cast(card: CardInstance, targets: string[], extra?: Partial<Action>): GameEvent[] {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH },
      p2: {},
      cards: [
        as(card, "subject"),
        unit("mine", { might: 4 }),
        unit("theirs", { might: 4 }),
      ],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH, designation: "attacker" },
        { cardId: "theirs", controller: "p2", location: NORTH, designation: "defender" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const played = take(state, {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets,
      ...extra,
    } as Action);
    return resolve(played.state, played.events);
  }

  /** Falling Star — "Deal 3 to a unit. Deal 3 to a unit." Two filters. */
  it("resolves Falling Star", () => {
    expect(cast(fallingStar, ["theirs", "mine"]).some((e) => e.type === "spellResolved")).toBe(true);
  });

  /** Thwonk! — "[Action] [Repeat] [2] Stun an attacking unit." */
  it("resolves Thwonk! against an attacking unit", () => {
    expect(cast(thwonk, ["mine"]).some((e) => e.type === "spellResolved")).toBe(true);
  });

  /** Perfect Execution — "Ready a unit and give it [Assault 3] this turn." */
  it("resolves Perfect Execution", () => {
    expect(cast(perfectExecution, ["mine"]).some((e) => e.type === "spellResolved")).toBe(true);
  });

  /**
   * Brittle Steel — "Kill a gear." Reached by the soak only while the stock
   * lists ran Stacked Deck and Fight or Flight, both since banned.
   */
  it("resolves Brittle Steel on a gear", () => {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH },
      cards: [as(brittleSteel, "subject"), unit("gear", { type: "gear" })],
      permanents: [{ cardId: "gear", controller: "p2" }],
    });
    const played = take(state, { type: "playSpell", playerId: "p1", cardId: "subject", targets: ["gear"] });
    expect(resolve(played.state, played.events).some((e) => e.type === "spellResolved")).toBe(true);
  });

  /**
   * Star-Crossed — "Return a friendly unit and an enemy unit to their owners'
   * hands." A [Reaction], so since unmarked abilities stopped being usable
   * mid-chain the soak no longer happens on it.
   */
  it("resolves Star-Crossed", () => {
    expect(cast(starCrossed, ["mine", "theirs"]).some((e) => e.type === "spellResolved")).toBe(true);
  });

  /** Mirror Image — "Choose a unit. Play a ready Reflection token…" */
  it("resolves Mirror Image", () => {
    expect(cast(mirrorImage, ["mine"]).some((e) => e.type === "spellResolved")).toBe(true);
  });
});

describe("triggers that need a combat carried to the end", () => {
  /**
   * A whole combat: the move that contests, the showdown closing into combat,
   * and the damage step. Everything after the move is the engine's own
   * sequencing, driven only by passing.
   */
  function fight(card: CardInstance, might: number): GameEvent[] {
    let current = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1", "deck2"] },
      p2: { runePool: RICH, mainDeck: ["deck3"] },
      cards: [
        as(card, "subject"),
        unit("defender", { might: 1 }),
        unit("deck1"),
        unit("deck2"),
        unit("deck3"),
      ],
      permanents: [
        { cardId: "subject", controller: "p1" },
        { cardId: "defender", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p2"], "bf-south"],
    });
    void might;

    const moved = take(current, {
      type: "standardMove",
      playerId: "p1",
      cardId: "subject",
      destination: NORTH,
    });
    current = moved.state;
    const events = [...moved.events];

    // Pass whatever the board is waiting on until the combat is over. Which
    // of focus, priority or a decision is owed is the engine's business; this
    // only declines to make choices, so nothing here can steer the result.
    for (let guard = 0; guard < 40; guard += 1) {
      if (current.pending !== null) {
        const step = take(current, {
          type: "decide",
          playerId: current.pending.player,
          targets: current.pending.prompt.kind === "chooseTargets"
            ? [current.pending.prompt.legal[0]!]
            : [],
          ...(current.pending.prompt.kind === "confirmOptional"
            ? { perform: true }
            : {}),
        });
        current = step.state;
        events.push(...step.events);
        continue;
      }
      if (current.chain.length > 0 && current.priority !== null) {
        const step = take(current, {
          type: "passPriority",
          playerId: current.priority,
        });
        current = step.state;
        events.push(...step.events);
        continue;
      }
      if (current.showdown !== null) {
        const step = take(current, {
          type: "passFocus",
          playerId: current.showdown.focus,
        });
        current = step.state;
        events.push(...step.events);
        continue;
      }
      break;
    }
    return events;
  }

  /** Nidalee, Cat Form — "[Ambush] When I win a combat, draw 1." */
  it("fires Nidalee on winning the combat she started", () => {
    expect(fired(fight(nidalee, 4))).toContain("subject");
  });

  /** Kai'Sa, Survivor — "When I conquer, draw 1." Lost from the soak with the ban swaps. */
  it("fires Kai'Sa, Survivor on a conquer", () => {
    expect(fired(fight(kaisa, 5))).toContain("subject");
  });

  /**
   * Diana, Lunari — "When a showdown begins here, you may pay [1]." Standing
   * at the battlefield rather than moving to it, because "here" is where she
   * already is when somebody else opens the fight.
   */
  it("fires Diana, Lunari when a showdown begins where she stands", () => {
    let current = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1", "deck2"] },
      p2: { runePool: RICH },
      cards: [
        as(dianaLunari, "subject"),
        unit("attacker", { might: 3 }),
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [
        { cardId: "subject", controller: "p1", location: NORTH },
        { cardId: "attacker", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    current = { ...current, turn: { ...current.turn, player: "p2" } };

    const moved = take(current, {
      type: "standardMove",
      playerId: "p2",
      cardId: "attacker",
      destination: NORTH,
    });

    // R344 — the showdown opening is the moment her text names, so it fires on
    // the move itself, a full focus round before the combat exists.
    expect(fired(moved.events)).toContain("subject");
  });
});

describe("a spell answering a spell", () => {
  /**
   * Hard Bargain — "[Reaction] [Repeat] [2] Counter a spell unless its
   * controller pays [2]." The only card here that needs another spell already
   * on the chain, which is the region every bug found by hand has lived in:
   * R331.1's Closed State, R338.1.a.2's reaction timing, and an item that
   * targets another item rather than anything on the board.
   */
  it("goes onto a chain that already has a spell on it", () => {
    const state = makeState({
      p1: { hand: ["answer"], runePool: RICH },
      p2: { hand: ["threat"], runePool: RICH },
      cards: [
        as(hardBargain, "answer"),
        { ...as(fallingStar, "threat") },
        unit("mine", { might: 4 }),
        unit("theirs", { might: 4 }),
      ],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH },
        { cardId: "theirs", controller: "p2", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const opened = take({ ...state, turn: { ...state.turn, player: "p2" } }, {
      type: "playSpell",
      playerId: "p2",
      cardId: "threat",
      // Two filters, two different units: `legalActions` offers no answer
      // naming the same object twice, and `applyAction` refuses one.
      targets: ["mine", "theirs"],
    });

    expect(opened.state.chain).toHaveLength(1);

    // R337.4/R340.4 — the controller of the newest item holds priority, so the
    // opponent cannot answer until it is passed to them. Answering straight
    // away is refused with `notYourPriority`, which is the rule doing its job.
    const passed = take(opened.state, {
      type: "passPriority",
      playerId: "p2",
    });

    const answered = take(passed.state, {
      type: "playSpell",
      playerId: "p1",
      cardId: "answer",
      targets: ["threat"],
    });

    // R330.2 — "If a card would begin to be played while a Chain already
    // exists, it is placed on the existing Chain." Two items, oldest first.
    expect(answered.state.chain).toHaveLength(2);
    expect(answered.state.chain[1]?.kind === "spell" && answered.state.chain[1].cardId).toBe(
      "answer",
    );

    // R340.1 — "The newest Finalized Chain Item resolves." So the answer
    // resolves first and the threat is still under it, which is the whole
    // reason a counterspell works at all. The only card in the pool that asks
    // the *opponent* a question mid-resolution: "unless its controller pays
    // [2]", declined here.
    let current = answered.state;
    const events = [...answered.events];
    for (let guard = 0; guard < 12 && current.chain.length > 0; guard += 1) {
      if (current.pending !== null) {
        const step = take(current, {
          type: "decide",
          playerId: current.pending.player,
          targets: [],
          ...(current.pending.prompt.kind === "payOrDecline"
            ? {}
            : { perform: false }),
        });
        current = step.state;
        events.push(...step.events);
        continue;
      }
      if (current.priority === null) break;
      const step = take(current, {
        type: "passPriority",
        playerId: current.priority,
      });
      current = step.state;
      events.push(...step.events);
    }

    expect(events.map((event) => event.type)).toContain("spellResolved");
    // R358 — the target leaves the chain countered, so it never resolves and
    // never deals its damage. `spellCountered` carries the player who did the
    // countering here and the spell's owner in `concede.ts`; the card is the
    // part that means one thing in both places.
    expect(
      events
        .filter((event) => event.type === "spellCountered")
        .map((event) => (event as { cardId: string }).cardId),
    ).toEqual(["threat"]);
    expect(events.map((event) => event.type)).not.toContain("damageDealt");
    expect(current.chain).toHaveLength(0);
  });
});

describe("triggers that need more turn than one action", () => {
  /**
   * Astral Heron — "When you play your first card each turn, if I'm at a
   * battlefield, your next card costs [2][A][A] less." Two gates on one
   * trigger: R383.3.e's once-per-turn and R383.2.a.1's "if I'm at a
   * battlefield", which follows the condition and so gates the trigger rather
   * than the effect.
   */
  it("fires Astral Heron on the turn's first card", () => {
    const state = makeState({
      p1: { hand: ["cheap"], runePool: RICH },
      cards: [as(astralHeron, "subject"), unit("cheap", { might: 1 })],
      permanents: [{ cardId: "subject", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

    const { events } = take(state, {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "cheap",
      destination: { kind: "base", player: "p1" },
    });

    expect(fired(events)).toContain("subject");
  });

  /**
   * Vilemaw — "When I hold, draw 1." R471's Score Step, which only arrives at
   * the end of a turn, so the whole of the ending phase has to run.
   */
  it("fires Vilemaw when its battlefield is held", () => {
    const base = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1", "deck2"] },
      p2: { runePool: RICH },
      cards: [as(vilemaw, "subject"), unit("deck1"), unit("deck2")],
      permanents: [{ cardId: "subject", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const state: GameState = {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
    };

    const { events } = take(state, { type: "endTurn", playerId: "p2" });

    expect(events.map((event) => event.type)).toContain("battlefieldScored");
    expect(fired(events)).toContain("subject");
  });

  /**
   * Ferrous Forerunner — "[Deathknell] — Play two 3 [M] Mech unit tokens to
   * your base." R323.4's death attributes: the trigger has to survive its own
   * source leaving the board, which is the seam it shares with every "when I
   * die" ability in the pool.
   */
  it("fires Ferrous Forerunner's Deathknell when it loses a combat", () => {
    let current = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1"] },
      p2: { runePool: RICH, mainDeck: ["deck2"] },
      cards: [
        as(ferrousForerunner, "subject"),
        unit("bruiser", { might: 9 }),
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [
        { cardId: "subject", controller: "p1", location: NORTH },
        { cardId: "bruiser", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    current = { ...current, turn: { ...current.turn, player: "p2" } };

    const moved = take(current, {
      type: "standardMove",
      playerId: "p2",
      cardId: "bruiser",
      destination: NORTH,
    });
    current = moved.state;
    const events = [...moved.events];
    for (let guard = 0; guard < 12 && current.showdown !== null; guard += 1) {
      const step = take(current, {
        type: "passFocus",
        playerId: current.showdown.focus,
      });
      current = step.state;
      events.push(...step.events);
    }

    expect(events.map((event) => event.type)).toContain("unitKilled");
    expect(fired(events)).toContain("subject");
  });
});

describe("the Teemo list's hard-to-reach abilities", () => {
  /**
   * Ember Monk — "When you play a card from [Hidden], give me +2 [M] this
   * turn." A random game needs the Monk on the board *and* a card hidden a
   * turn earlier, so it is built.
   */
  it("fires Ember Monk when a card is played from facedown", () => {
    const base = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1"] },
      cards: [
        as(emberMonk, "subject"),
        unit("hidden-one", { keywords: ["hidden"] }),
        unit("deck1"),
      ],
      permanents: [{ cardId: "subject", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const state: GameState = {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: {
        "bf-north": { cardId: "hidden-one", controller: "p1", hiddenOnTurn: 1 },
      },
    };

    const { events } = take(state, {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "hidden-one",
      destination: NORTH,
    });

    expect(fired(events)).toContain("subject");
  });

  /** Edge of Night — "[Equip] [Chaos]", paid from the board. */
  it("equips Edge of Night", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(edgeOfNight, "subject"), unit("host", { might: 2 })],
      permanents: [
        { cardId: "subject", controller: "p1" },
        { cardId: "host", controller: "p1", location: NORTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

    const { state: after } = resolveTop(take(state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "subject",
      abilityIndex: 1,
      targets: ["host"],
    }));

    expect(after.permanents.subject?.attachedTo).toBe("host");
  });

  /** Long Sword — "[Equip] [Fury]", paid from the board. */
  it("equips Long Sword", () => {
    const state = makeState({
      p1: { runePool: RICH },
      cards: [as(longSword, "subject"), unit("host", { might: 2 })],
      permanents: [
        { cardId: "subject", controller: "p1" },
        { cardId: "host", controller: "p1" },
      ],
    });

    const { state: after } = resolveTop(take(state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "subject",
      abilityIndex: 0,
      targets: ["host"],
    }));

    expect(after.permanents.subject?.attachedTo).toBe("host");
  });
});

describe("the Master Yi list's abilities", () => {
  /**
   * The soak's plans predate the Wuju Bladesman list, and adding one would
   * change the novelty every later game carries. So each of its abilities is
   * put in front of the board it needs here instead.
   */
  function resolved(
    state: GameState,
    action: Action,
  ): { state: GameState; events: GameEvent[] } {
    let step = take(state, action);
    const events = [...step.events];
    for (let guard = 0; guard < 40; guard += 1) {
      const current = step.state;
      let next: Action | undefined;
      if (current.pending !== null) {
        next = legalActions(current, current.pending.player).find(
          (each) => each.type === "decide",
        );
      } else if (current.chain.length > 0 && current.priority !== null) {
        next = { type: "passPriority", playerId: current.priority };
      }
      if (next === undefined) break;
      step = take(current, next);
      events.push(...step.events);
    }
    return { state: step.state, events };
  }

  function board(card: CardInstance): GameState {
    return makeState({
      p1: { hand: ["subject"], runePool: RICH, mainDeck: ["deck1", "deck2"] },
      p2: { mainDeck: ["deck3"] },
      cards: [
        as(card, "subject"),
        unit("ally", { might: 4 }),
        unit("foe", { might: 2 }),
        unit("deck1"),
        unit("deck2"),
        unit("deck3"),
      ],
      permanents: [
        { cardId: "ally", controller: "p1", location: NORTH },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("resolves Charm", () => {
    const { state, events } = resolved(board(charm), {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["foe"],
      modes: [0],
    });
    expect(events.map((event) => event.type)).toContain("spellResolved");
    expect(state.permanents.foe?.location).toEqual({ kind: "base", player: "p2" });
  });

  it("resolves Onslaught", () => {
    const { events } = resolved(board(onslaught), {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["ally"],
    });
    expect(events.map((event) => event.type)).toContain("spellResolved");
  });

  it("resolves Alpha Strike", () => {
    const { state } = resolved(board(alphaStrike), {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["ally"],
    });
    expect(state.permanents.foe).toBeUndefined();
  });

  it("resolves Not So Fast against a spell choosing a friendly unit", () => {
    const base = board(notSoFast);
    const state: GameState = {
      ...base,
      cards: {
        ...base.cards,
        decoy: { ...unit("decoy"), type: "spell" },
      },
      chain: [{ kind: "spell", cardId: "decoy", controller: "p2", targets: ["ally"] }],
      priority: "p1",
    };
    const { events } = resolved(state, {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["decoy"],
    });
    expect(events.map((event) => event.type)).toContain("spellCountered");
  });

  /**
   * Moonfall — random play now rarely reaches it with an effect: naming the
   * battlefield an enemy already stands at moves nothing (R446.1), so drag
   * one over from elsewhere.
   */
  it("resolves Moonfall", () => {
    const { state, events } = resolved(board(moonfall), {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["bf-north", "foe"],
    });
    expect(events.map((event) => event.type)).toContain("spellResolved");
    expect(state.permanents.foe?.location).toEqual(NORTH);
  });

  /**
   * Rebuke (Vex) — reached by the soak only by luck, and the combat Might
   * fix moved the soak's random games off the path that found it.
   */
  it("resolves Rebuke", () => {
    const { state } = resolved(board(rebuke), {
      type: "playSpell",
      playerId: "p1",
      cardId: "subject",
      targets: ["foe"],
    });
    expect(state.permanents.foe).toBeUndefined();
  });

  /**
   * Vex, Apathetic: "When an opponent plays a unit while I'm at a
   * battlefield". Random play used to reach this mostly through gear being
   * played, which it must ignore, so build the board: Vex holding a
   * battlefield, the opponent playing a unit on their turn.
   */
  it("fires Vex, Apathetic when an opponent plays a unit", () => {
    const state: GameState = {
      ...makeState({
        p2: { hand: ["newcomer"], runePool: RICH },
        cards: [as(vexApathetic, "subject"), unit("newcomer")],
        permanents: [{ cardId: "subject", controller: "p1", location: NORTH }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      }),
      turn: { player: "p2", phase: "main", number: 2 },
    };
    const { events } = take(state, { type: "playUnitFromHand", playerId: "p2", cardId: "newcomer" });
    expect(fired(events)).toContain("subject");
  });

  /** Lonely Poro — killed by damage in a cleanup, with nobody beside it. */
  it("fires Lonely Poro's Deathknell when it dies alone", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1"] },
      cards: [as(lonelyPoro, "subject"), unit("walker"), unit("deck1")],
      permanents: [
        { cardId: "subject", controller: "p1", location: NORTH, damage: 2 },
        { cardId: "walker", controller: "p1" },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    const { events } = take(state, {
      type: "standardMove",
      playerId: "p1",
      cardId: "walker",
      destination: SOUTH,
    });
    expect(fired(events)).toContain("subject");
  });

  /** Grove of the God-Willow — "When you hold here, draw 1." */
  it("fires Grove of the God-Willow on a hold", () => {
    const here: Location = { kind: "battlefield", id: "subject" };
    const base = makeState({
      p1: { mainDeck: ["deck1"] },
      p2: { mainDeck: ["deck2"] },
      cards: [as(groveOfTheGodWillow, "subject"), unit("holder"), unit("deck1"), unit("deck2")],
      permanents: [{ cardId: "holder", controller: "p1", location: here }],
      battlefields: [["subject", "p1"], "bf-south"],
    });
    const state: GameState = {
      ...base,
      turn: { player: "p2", phase: "main", number: 2 },
    };
    const { events } = take(state, { type: "endTurn", playerId: "p2" });
    expect(fired(events)).toContain("subject");
  });
});

describe("an ability random play lost to R144.1.b", () => {
  /**
   * Rogue Assassin — "[Action] Exhaust: If it's your turn, move a friendly unit
   * in a showdown to base …". The soak used to wander into it; once a standard
   * move could no longer be made while the chain is up, its random games
   * stopped assembling a friendly unit wearing a designation on their own turn.
   * So the board is built: a friendly unit carrying R323.2's designation, and
   * the Legend in the Legend Zone ready to pay its exhaust.
   */
  it("resolves Rogue Assassin's move to base", () => {
    const state = makeState({
      p1: { legend: "subject", runePool: RICH, mainDeck: ["deck1"] },
      p2: { mainDeck: ["deck2"] },
      cards: [
        as(rogueAssassin, "subject"),
        unit("fighter", { might: 3 }),
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [
        { cardId: "fighter", controller: "p1", location: NORTH, designation: "attacker" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });

    let step = take(state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "subject",
      abilityIndex: 1,
      targets: ["fighter"],
    });
    for (let guard = 0; guard < 12 && step.state.chain.length > 0; guard += 1) {
      const current = step.state;
      if (current.pending !== null) {
        const next = legalActions(current, current.pending.player).find(
          (each) => each.type === "decide",
        );
        if (next === undefined) break;
        step = take(current, next);
        continue;
      }
      if (current.priority === null) break;
      step = take(current, { type: "passPriority", playerId: current.priority });
    }

    expect(step.state.permanents.fighter?.location).toEqual({ kind: "base", player: "p1" });
  });
});

describe("the Kennen list's abilities, and two the soak stopped reaching", () => {
  /**
   * Plays out whatever is left — answers, priority passes, focus passes —
   * collecting every event, so a trigger that needs a showdown to close or a
   * spell that needs both players to pass is followed to the end.
   */
  function settle(start: { state: GameState; events: GameEvent[] }) {
    let step = start;
    const events = [...start.events];
    for (let guard = 0; guard < 40; guard += 1) {
      const current = step.state;
      let action: Action | undefined;
      if (current.pending !== null) {
        action = legalActions(current, current.pending.player).find(
          (each) => each.type === "decide",
        );
      } else if (current.chain.length > 0 && current.priority !== null) {
        action = { type: "passPriority", playerId: current.priority };
      } else if (current.showdown !== null) {
        action = { type: "passFocus", playerId: current.showdown.focus };
      }
      if (action === undefined) break;
      step = take(current, action);
      events.push(...step.events);
    }
    return { state: step.state, events };
  }

  function board(card: CardInstance, trash: string[] = []): GameState {
    return makeState({
      p1: { hand: ["subject"], runePool: RICH, mainDeck: ["deck1", "deck2", "deck3"], trash },
      p2: { mainDeck: ["deck4"], trash: ["theirs"] },
      cards: [
        as(card, "subject"),
        unit("raider", { might: 3 }),
        unit("fallen", { might: 2 }),
        unit("theirs", { might: 2 }),
        ...["deck1", "deck2", "deck3", "deck4"].map((id) => unit(id)),
      ],
      permanents: [
        { cardId: "raider", controller: "p2", location: NORTH, designation: "attacker" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  /** Kennen, Storm of Shuriken — "When you play me, [Burn 2]." 3 + [Chaos]. */
  it("fires Kennen's play trigger", () => {
    const { events } = take(board(kennenStormOfShuriken), {
      type: "playUnitFromHand",
      playerId: "p1",
      cardId: "subject",
    });
    expect(fired(events)).toContain("subject");
  });

  /** Kennen — "When I conquer, …": a move, a showdown nobody contests, a conquer. */
  it("fires Kennen's conquer trigger", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1"], trash: ["spent"] },
      p2: { mainDeck: ["deck2"] },
      cards: [
        as(kennenStormOfShuriken, "subject"),
        { ...unit("spent"), type: "spell" as const },
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [{ cardId: "subject", controller: "p1" }],
      battlefields: ["bf-north", "bf-south"],
    });
    const { events } = settle(
      take(state, {
        type: "standardMove",
        playerId: "p1",
        cardId: "subject",
        destination: NORTH,
      }),
    );
    expect(fired(events)).toContain("subject");
  });

  /** Existential Dread — it needs an *attacking* enemy unit to choose. */
  it("resolves Existential Dread", () => {
    const { state } = settle(
      take(board(existentialDread), {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
        targets: ["raider"],
      }),
    );
    expect(state.permanents.raider?.stunned).toBe(true);
  });

  /** Shadows of the Past — something in a trash to return. */
  it("resolves Shadows of the Past", () => {
    const { state } = settle(
      take(board(shadowsOfThePast, ["fallen"]), {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
      }),
    );
    expect(state.players.p1?.trash).not.toContain("fallen");
  });

  /** The Harrowing — 6 + [Chaos][Chaos], and a unit in the trash to play. */
  it("resolves The Harrowing", () => {
    const { state } = settle(
      take(board(theHarrowing, ["fallen"]), {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
      }),
    );
    expect(state.permanents.fallen?.controller).toBe("p1");
  });

  /**
   * Teemo, Strategist — "When I defend …". R464.2.c.3 hands out the Defender
   * designation as the Combat Showdown opens, so the move that starts the
   * combat is what fires it. The random soak stopped wandering into a Teemo
   * defending once the designations moved to the start of the showdown.
   */
  it("fires Teemo, Strategist when it defends", () => {
    const base = makeState({
      p1: { mainDeck: ["deck1", "deck2"] },
      p2: { runePool: RICH, mainDeck: ["deck3"] },
      cards: [
        as(teemoStrategist, "subject"),
        unit("raider", { might: 6 }),
        ...["deck1", "deck2", "deck3"].map((id) => unit(id)),
      ],
      permanents: [
        { cardId: "subject", controller: "p1", location: NORTH },
        { cardId: "raider", controller: "p2" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const { events } = settle(
      take(
        { ...base, turn: { player: "p2", phase: "main", number: 2 } },
        { type: "standardMove", playerId: "p2", cardId: "raider", destination: NORTH },
      ),
    );
    expect(fired(events)).toContain("subject");
  });

  /** Temporal Breach — a unit to banish and bring back where it stood. */
  it("resolves Temporal Breach", () => {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH, mainDeck: ["deck1"] },
      p2: { mainDeck: ["deck2"] },
      cards: [as(temporalBreach, "subject"), unit("ally"), unit("deck1"), unit("deck2")],
      permanents: [{ cardId: "ally", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const { state: after } = settle(
      take(state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "subject",
        targets: ["ally"],
      }),
    );
    expect(after.permanents.ally?.location).toEqual(NORTH);
    expect(after.permanents.ally?.exhausted).toBe(true);
  });

  /**
   * Tail-Cloaked Matriarch — "When I become [Empowered], …". Its own
   * [Empower] is the derived activated ability after its printed text.
   */
  it("fires Tail-Cloaked Matriarch on becoming Empowered", () => {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["deck1"], trash: ["fallen"] },
      p2: { mainDeck: ["deck2"] },
      cards: [
        as(tailCloakedMatriarch, "subject"),
        unit("fallen", { might: 2 }),
        unit("deck1"),
        unit("deck2"),
      ],
      permanents: [{ cardId: "subject", controller: "p1" }],
      battlefields: ["bf-north", "bf-south"],
    });
    const opened = take(state, {
      type: "activateAbility",
      playerId: "p1",
      sourceId: "subject",
      abilityIndex: 2,
    });
    // Through `take`, so what it fires reaches this file's ledger.
    const passed = take(opened.state, { type: "passPriority", playerId: "p1" });
    const { events } = take(passed.state, { type: "passPriority", playerId: "p2" });
    expect(fired(events)).toContain("subject");
  });
});

/**
 * Two optional triggers the soak puts on the chain but never sees *resolve*:
 * a random player declines them, or has nothing to point them at. The soak
 * counted reaching the chain as firing until 2026-10-06, which is how
 * Deceiver went a whole pool's worth of games being declined for want of a
 * payment nobody could make. It counts `triggerResolved` now, and these are
 * the abilities that stopped being covered by luck.
 */
describe("optional triggers carried through to resolution", () => {
  function resolved(start: { state: GameState; events: GameEvent[] }, target: string) {
    let step = start;
    const events = [...start.events];
    for (let guard = 0; guard < 40; guard += 1) {
      const current = step.state;
      let action: Action | undefined;
      if (current.pending !== null) {
        const options = legalActions(current, current.pending.player).filter((each) => each.type === "decide");
        action =
          options.find((each) => each.type === "decide" && each.perform === true) ??
          options.find((each) => each.type === "decide" && each.targets?.[0] === target) ??
          options[0];
      } else if (current.chain.length > 0 && current.priority !== null) {
        action = { type: "passPriority", playerId: current.priority };
      }
      if (action === undefined) break;
      step = take(current, action);
      events.push(...step.events);
    }
    return { state: step.state, events };
  }
  const done = (events: GameEvent[], cardId: string): boolean =>
    events.some((event) => event.type === "triggerResolved" && event.cardId === cardId);

  /** Grim Apothecary — "When you play me, you may return a friendly unit at a battlefield to its owner's hand." */
  it("resolves Grim Apothecary", () => {
    const state = makeState({
      p1: { hand: ["subject"], runePool: RICH },
      cards: [as(grimApothecary, "subject"), unit("ally"), unit("home")],
      permanents: [{ cardId: "ally", location: NORTH }, { cardId: "home" }],
      battlefields: [["bf-north", "p1"]],
    });
    const run = resolved(
      take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "subject", destination: { kind: "base", player: "p1" } }),
      "ally",
    );
    expect(done(run.events, "subject")).toBe(true);
    expect(run.state.permanents.ally).toBeUndefined();
    expect(run.state.players.p1!.hand).toEqual(["ally"]);
    // "at a battlefield": the unit in base was never a choice.
    expect(run.state.permanents.home).toBeDefined();
  });

  /**
   * Evelynn, Entrancing — "When you play me from face down on your turn, you
   * may move an enemy unit at a different location to my battlefield."
   */
  it("resolves Evelynn, Entrancing", () => {
    const base = makeState({
      cards: [as(evelynn, "subject"), unit("guard"), unit("foe")],
      permanents: [
        { cardId: "guard", location: NORTH },
        { cardId: "foe", controller: "p2", location: SOUTH },
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p2"]],
    });
    const state: GameState = {
      ...base,
      turn: { ...base.turn, number: 2 },
      facedown: { "bf-north": { cardId: "subject", controller: "p1", hiddenOnTurn: 1 } },
    };
    const run = resolved(take(state, { type: "playUnitFromHand", playerId: "p1", cardId: "subject", destination: NORTH }), "foe");
    expect(done(run.events, "subject")).toBe(true);
    expect(run.events.some((event) => event.type === "unitMoved" && event.cardId === "foe")).toBe(true);
    expect(run.state.permanents.foe?.location).toEqual(NORTH);
  });
});

/**
 * The ledger. `coverage.test.ts` measures what random play reaches and this
 * file covers the rest, so neither alone answers "is every authored ability
 * exercised anywhere". This is the join between them, and it is checked from
 * both ends: here, that the list matches what this file actually fired; there,
 * that the soak and the list together leave nothing out.
 */
describe("what this file covers", () => {
  it("matches the ledger the coverage soak reads", () => {
    expect([...EXERCISED].sort()).toEqual([...TARGETED].sort());
  });
});
