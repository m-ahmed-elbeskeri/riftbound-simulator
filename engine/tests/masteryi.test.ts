import { describe, expect, it } from "vitest";
import { applyAction } from "../src/actions.js";
import type { Action } from "../src/actions.js";
import { startGame, validateDeck } from "../src/deck.js";
import { DECK_LISTS, instantiate, matchup } from "../src/decks/index.js";
import {
  alphaStrike,
  charm,
  decreeOfFocus,
  disarmingRake,
  fioraPeerless,
  groveOfTheGodWillow,
  lonelyPoro,
  masterYiTempered,
  notSoFast,
  onslaught,
  ruinRunner,
  wujuBladesman,
} from "../src/decks/masteryi.js";
import { legalTargets } from "../src/decisions.js";
import { rengarTrophyHunter, starSpring } from "../src/decks/rengar.js";
import type { GameEvent } from "../src/events.js";
import { characteristicsOf, mightOf } from "../src/layers.js";
import { legalActions } from "../src/legal.js";
import { seatOf } from "../src/state.js";
import type {
  CardId,
  CardInstance,
  GameState,
  Location,
  PlayerId,
} from "../src/state.js";
import { makeState, pool, unit } from "./fixtures.js";
import { checkInvariants } from "./invariants.js";
import { chooseAction } from "./random-play.js";

const NORTH: Location = { kind: "battlefield", id: "bf-north" };
const SOUTH: Location = { kind: "battlefield", id: "bf-south" };
const P1_BASE: Location = { kind: "base", player: "p1" };
const P2_BASE: Location = { kind: "base", player: "p2" };
const RICH = pool({
  energy: 20,
  power: { calm: 9, body: 9 },
  universalPower: 9,
});

function take(
  state: GameState,
  action: Action,
): { state: GameState; events: GameEvent[] } {
  const result = applyAction(state, action);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return { state: result.state, events: result.events };
}

/**
 * Answers every outstanding decision and lets the chain empty. `prefer` picks
 * among a decision's answers; the first legal one is the default.
 */
function settle(
  from: { state: GameState; events: GameEvent[] },
  prefer: (options: Action[]) => Action | undefined = () => undefined,
): { state: GameState; events: GameEvent[] } {
  let state = from.state;
  const events = [...from.events];
  for (let guard = 0; guard < 60; guard += 1) {
    let next: Action | undefined;
    if (state.pending !== null) {
      const options = legalActions(state, state.pending.player).filter(
        (action) => action.type === "decide",
      );
      next = prefer(options) ?? options[0];
    } else if (state.chain.length > 0 && state.priority !== null) {
      next = { type: "passPriority", playerId: state.priority };
    }
    if (next === undefined) break;
    const step = take(state, next);
    state = step.state;
    events.push(...step.events);
  }
  return { state, events };
}

const choosing =
  (id: CardId) =>
  (options: Action[]): Action | undefined =>
    options.find(
      (action) => action.type === "decide" && action.targets?.includes(id),
    );

/** Answers decisions from a script, one id per decision, in order. */
function scripted(ids: CardId[]) {
  let at = 0;
  return (options: Action[]): Action | undefined => {
    const id = ids[at];
    at += 1;
    return id === undefined ? undefined : choosing(id)(options);
  };
}

function withSeat(
  state: GameState,
  id: PlayerId,
  patch: Partial<GameState["players"][PlayerId]>,
): GameState {
  return {
    ...state,
    players: { ...state.players, [id]: { ...seatOf(state, id), ...patch } },
  };
}

// ---------------------------------------------------------------------------
// The list.
// ---------------------------------------------------------------------------

const SEATED = DECK_LISTS.map((list) => instantiate(list, "p1"));
const registry: Record<CardId, CardInstance> = Object.fromEntries(
  SEATED.flatMap((each) => each.cards).map((card) => [card.id, card]),
);
const YI_AT = DECK_LISTS.findIndex(
  (list) => list.name === "Wuju Bladesman (Master Yi)",
);

describe("the Master Yi deck is legal", () => {
  it("is appended after the first six", () => {
    expect(YI_AT).toBe(6);
    expect(DECK_LISTS[5]!.name).toBe("Swift Scout (Teemo)");
  });

  it("passes every R103 check", () => {
    expect(validateDeck(SEATED[YI_AT]!.deck, registry)).toEqual([]);
  });

  it("is 40 cards, 12 runes and 3 battlefields", () => {
    const deck = SEATED[YI_AT]!.deck;
    expect(deck.mainDeck).toHaveLength(40);
    expect(deck.runeDeck).toHaveLength(12);
    expect(deck.battlefields).toHaveLength(3);
  });

  /** R103.1.b — every main-deck card inside the Legend's Calm / Body. */
  it("stays inside Calm and Body", () => {
    const list = DECK_LISTS[YI_AT]!;
    for (const [card] of list.main) {
      for (const domain of card.domains ?? []) {
        expect(["calm", "body"]).toContain(domain);
      }
    }
  });

  it("is exactly the stock list", () => {
    const counts = Object.fromEntries(
      DECK_LISTS[YI_AT]!.main.map(([card, n]) => [card.name, n]),
    );
    expect(counts).toEqual({
      "Master Yi, Tempered": 1,
      Charm: 3,
      Defy: 3,
      Discipline: 3,
      "First Mate": 3,
      "Pit Rookie": 3,
      "Lonely Poro": 3,
      "Punch First": 3,
      "Scuttle Crab": 3,
      "Rengar, Trophy Hunter": 3,
      "En Garde": 2,
      // Zhonya's Hourglass, banned on 23 Nov 2026, became a Disarming Rake
      // and a second Sabotage from the list's sideboard (yi-bo3.json).
      "Disarming Rake": 1,
      "Ruin Runner": 2,
      Rampage: 2,
      Sabotage: 2,
      "Not So Fast": 1,
      "Alpha Strike": 1,
      Onslaught: 1,
    });
    expect(DECK_LISTS[YI_AT]!.battlefields.map((card) => card.name)).toEqual([
      "Grove of the God-Willow",
      // Emperor's Dais and Star Spring were banned on 23 Nov 2026.
      "Seat of Power",
      "Abandoned Hall",
    ]);
    expect(DECK_LISTS[YI_AT]!.runes).toEqual([["body", 7], ["calm", 5]]);
  });
});

// ---------------------------------------------------------------------------
// Wuju Bladesman.
// ---------------------------------------------------------------------------

describe("Wuju Bladesman — a friendly unit defending alone gets +2 [M]", () => {
  function board(
    extra: { cardId: string; controller: PlayerId; location: Location; designation?: "attacker" | "defender" }[] = [],
  ): GameState {
    return makeState({
      p1: { legend: "yi" },
      cards: [
        { ...wujuBladesman, id: "yi" },
        unit("guard", { might: 3 }),
        unit("friend", { might: 1 }),
        unit("raider", { might: 4 }),
      ],
      permanents: [
        { cardId: "guard", controller: "p1", location: NORTH, designation: "defender" },
        { cardId: "raider", controller: "p2", location: NORTH, designation: "attacker" },
        ...extra,
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
  }

  it("gives a lone defender +2", () => {
    expect(mightOf(board(), "guard")).toBe(5);
  });

  it("does nothing while another friendly unit is there", () => {
    const state = board([
      { cardId: "friend", controller: "p1", location: NORTH, designation: "defender" },
    ]);
    expect(mightOf(state, "guard")).toBe(3);
    expect(mightOf(state, "friend")).toBe(1);
  });

  it("ignores a friendly unit somewhere else", () => {
    const state = board([{ cardId: "friend", controller: "p1", location: SOUTH }]);
    expect(mightOf(state, "guard")).toBe(5);
  });

  it("does not reach an attacker, nor an opponent's defender", () => {
    expect(mightOf(board(), "raider")).toBe(4);
    const flipped = makeState({
      p1: { legend: "yi" },
      cards: [{ ...wujuBladesman, id: "yi" }, unit("mine", { might: 3 }), unit("theirs", { might: 3 })],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH, designation: "attacker" },
        { cardId: "theirs", controller: "p2", location: NORTH, designation: "defender" },
      ],
      battlefields: ["bf-north", "bf-south"],
    });
    expect(mightOf(flipped, "mine")).toBe(3);
    expect(mightOf(flipped, "theirs")).toBe(3);
  });

  it("is a Legend's passive: without it in the Legend Zone, nothing", () => {
    expect(mightOf(withSeat(board(), "p1", { legend: null }), "guard")).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Master Yi, Tempered.
// ---------------------------------------------------------------------------

describe("Master Yi, Tempered", () => {
  function board(xp: number): GameState {
    return withSeat(
      makeState({
        cards: [{ ...masterYiTempered, id: "yi" }],
        permanents: [{ cardId: "yi", controller: "p1", location: NORTH }],
        battlefields: [["bf-north", "p1"], "bf-south"],
      }),
      "p1",
      { xp },
    );
  }

  it("has [Hunt 2]", () => {
    expect(characteristicsOf(board(0), "yi").hunt).toBe(2);
  });

  it("has neither [Deflect] nor [Ganking] below Level 6", () => {
    const keywords = characteristicsOf(board(5), "yi").keywords;
    expect(keywords).not.toContain("deflect");
    expect(keywords).not.toContain("ganking");
  });

  /** R824.1.b.1 — "while you have 6 or more XP". */
  it("has both at Level 6", () => {
    const traits = characteristicsOf(board(6), "yi");
    expect(traits.keywords).toContain("deflect");
    expect(traits.keywords).toContain("ganking");
    expect(traits.deflect).toBe(1);
  });

  /** R823 — a hold gains 2 XP, which is what gets him to Level 6. */
  it("gains 2 XP on a hold", () => {
    const base = board(4);
    const state: GameState = {
      ...withSeat(base, "p1", { mainDeck: ["d1"] }),
      cards: { ...base.cards, d1: unit("d1"), d2: unit("d2") },
      players: {
        ...withSeat(base, "p1", { mainDeck: ["d1"] }).players,
        p2: { ...seatOf(base, "p2"), mainDeck: ["d2"] },
      },
      turn: { player: "p2", phase: "main", number: 2 },
    };
    const { state: after } = settle(take(state, { type: "endTurn", playerId: "p2" }));
    expect(seatOf(after, "p1").xp).toBe(6);
    expect(characteristicsOf(after, "yi").keywords).toContain("ganking");
  });
});

// ---------------------------------------------------------------------------
// The main-deck cards.
// ---------------------------------------------------------------------------

function holding(
  card: CardInstance,
  extra: Partial<GameState["players"][PlayerId]> = {},
): GameState {
  return makeState({
    p1: { hand: [card.id], runePool: RICH, mainDeck: ["d1", "d2", "d3"], ...extra },
    p2: { mainDeck: ["e1"], runePool: RICH },
    cards: [
      card,
      unit("ally", { might: 4 }),
      unit("foe", { might: 2 }),
      unit("foe2", { might: 2 }),
      unit("homebody", { might: 1 }),
      unit("d1"),
      unit("d2"),
      unit("d3"),
      unit("e1"),
    ],
    permanents: [
      { cardId: "ally", controller: "p1", location: NORTH },
      { cardId: "foe", controller: "p2", location: SOUTH },
      { cardId: "foe2", controller: "p2", location: NORTH },
      { cardId: "homebody", controller: "p2", location: P2_BASE },
    ],
    battlefields: [["bf-north", "p1"], "bf-south"],
  });
}

describe("Charm — move an enemy unit", () => {
  const card = { ...charm, id: "charm" };

  it("sends one at a battlefield to its base", () => {
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "charm",
        targets: ["foe"],
        modes: [0],
      }),
    );
    expect(state.permanents.foe?.location).toEqual(P2_BASE);
  });

  it("brings one from its base to a chosen battlefield", () => {
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "charm",
        targets: ["homebody", "bf-south"],
        modes: [1],
      }),
    );
    expect(state.permanents.homebody?.location).toEqual(SOUTH);
  });

  it("moves one battlefield to battlefield", () => {
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "charm",
        targets: ["foe", "bf-north"],
        modes: [1],
      }),
    );
    expect(state.permanents.foe?.location).toEqual(NORTH);
  });

  // R446.1: a Move is a change of position. Naming the battlefield the unit
  // already stands at used to log "moved from South to South"; then it moved
  // nothing; now it is not a destination that can be chosen at all (R355.16).
  it("does not take the battlefield the unit already stands at as a destination", () => {
    const here: Action = { type: "playSpell", playerId: "p1", cardId: "charm", targets: ["foe", "bf-south"], modes: [1] };
    expect(applyAction(holding(card), here)).toMatchObject({ ok: false, reason: "invalidTarget" });
    const offered = legalActions(holding(card), "p1").filter((a) => a.type === "playSpell" && a.cardId === "charm");
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.some((a) => a.type === "playSpell" && a.targets?.[0] === "foe" && a.targets?.[1] === "bf-south")).toBe(false);
  });

  // R190.3.a: arriving at a battlefield you don't control applies Contested,
  // whoever did the moving. A charmed unit landing among the caster's units
  // used to sit there with no showdown and no combat, into the next turn.
  it("contests the battlefield it drags an enemy onto, so a showdown opens", () => {
    const { events } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "charm",
        targets: ["homebody", "bf-north"],
        modes: [1],
      }),
    );
    expect(events.some((e) => e.type === "showdownOpened" && e.battlefieldId === "bf-north")).toBe(true);
  });

  it("will not move a friendly unit", () => {
    expect(
      applyAction(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "charm",
        targets: ["ally"],
        modes: [0],
      }),
    ).toEqual({ ok: false, reason: "invalidTarget" });
  });
});

describe("Lonely Poro — [Deathknell] if I died alone, draw 1", () => {
  function dies(company: boolean, companyDiesToo = false): GameState {
    const state = makeState({
      p1: { runePool: RICH, mainDeck: ["d1"] },
      cards: [
        { ...lonelyPoro, id: "poro" },
        unit("walker"),
        unit("buddy", { might: 3 }),
        unit("d1"),
      ],
      permanents: [
        { cardId: "poro", controller: "p1", location: NORTH, damage: 2 },
        { cardId: "walker", controller: "p1" },
        ...(company
          ? [{ cardId: "buddy", controller: "p1" as const, location: NORTH, ...(companyDiesToo ? { damage: 3 } : {}) }]
          : []),
      ],
      battlefields: [["bf-north", "p1"], ["bf-south", "p1"]],
    });
    // Any cleanup kills the lethally damaged Poro (R428.1.a.2).
    return settle(
      take(state, {
        type: "standardMove",
        playerId: "p1",
        cardId: "walker",
        destination: SOUTH,
      }),
    ).state;
  }

  it("draws when it died with no other friendly unit there", () => {
    const state = dies(false);
    expect(state.permanents.poro).toBeUndefined();
    expect(seatOf(state, "p1").hand).toEqual(["d1"]);
  });

  it("does not draw when it had company", () => {
    const state = dies(true);
    expect(state.permanents.poro).toBeUndefined();
    expect(seatOf(state, "p1").hand).toEqual([]);
  });

  // R323.4 — "alone" is how the board stood as it died. Its companion dying
  // in the same cleanup is gone by the time the Deathknell resolves, which
  // used to make the Poro look alone and draw.
  it("does not draw when its company died alongside it", () => {
    const state = dies(true, true);
    expect(state.permanents.poro).toBeUndefined();
    expect(state.permanents.buddy).toBeUndefined();
    expect(seatOf(state, "p1").hand).toEqual([]);
  });
});

describe("Ruin Runner — can't be chosen by enemy spells and abilities", () => {
  const state = makeState({
    cards: [{ ...ruinRunner, id: "runner" }],
    permanents: [{ cardId: "runner", controller: "p1", location: NORTH }],
    battlefields: [["bf-north", "p1"], "bf-south"],
  });

  it("is not offered to the opponent", () => {
    expect(legalTargets(state, "p2", { type: "unit" })).not.toContain("runner");
  });

  it("is still its controller's to choose", () => {
    expect(legalTargets(state, "p1", { type: "unit" })).toContain("runner");
  });
});

describe("Not So Fast — counter an enemy spell or ability that chooses a friendly unit or gear", () => {
  const card = { ...notSoFast, id: "nsf" };

  function facing(targets: CardId[], runePool = RICH): GameState {
    const base = holding(card, { runePool });
    return {
      ...base,
      cards: { ...base.cards, zap: { ...unit("zap"), type: "spell" } },
      chain: [{ kind: "spell", cardId: "zap", controller: "p2", targets }],
      priority: "p1",
    };
  }

  const CAST: Action = {
    type: "playSpell",
    playerId: "p1",
    cardId: "nsf",
    targets: ["zap"],
  };

  it("counters a spell aimed at a friendly unit", () => {
    const { state, events } = settle(take(facing(["ally"]), CAST));
    expect(events).toContainEqual({ type: "spellCountered", playerId: "p1", cardId: "zap" });
    expect(seatOf(state, "p2").trash).toContain("zap");
  });

  it("cannot be aimed at a spell that chooses only enemy units", () => {
    expect(applyAction(facing(["foe"]), CAST)).toEqual({
      ok: false,
      reason: "invalidTarget",
    });
  });

  /** R123 / R425.1.a — an ability is countered by clearing it from the chain. */
  it("counters a triggered ability aimed at a friendly unit", () => {
    const base = holding(card);
    const state: GameState = {
      ...base,
      cards: { ...base.cards, stinger: unit("stinger", { keywords: ["deflect"] }) },
      permanents: {
        ...base.permanents,
        stinger: {
          cardId: "stinger",
          controller: "p2",
          exhausted: false,
          location: NORTH,
          damage: 0,
        },
      },
      chain: [
        {
          kind: "trigger",
          sourceId: "stinger",
          controller: "p2",
          targets: ["ally"],
          ability: {
            kind: "triggered",
            trigger: { on: "unitPlayed", subject: "self" },
            targeting: { filters: [{ type: "unit" }] },
            effect: { op: "dealDamage", amount: 3, targetIndex: 0 },
          },
        },
      ],
      priority: "p1",
      // Exactly Not So Fast's cost: a Deflect tax on the trigger's source
      // would make it unaffordable (R355.9.c — they are separate objects).
      players: {
        ...base.players,
        p1: { ...seatOf(base, "p1"), runePool: pool({ energy: 2, power: { calm: 1 } }) },
      },
    };
    const { state: after } = settle(
      take(state, { type: "playSpell", playerId: "p1", cardId: "nsf", targets: ["stinger"] }),
    );
    expect(after.chain).toEqual([]);
    expect(after.permanents.ally?.damage).toBe(0);
  });

  it("ignores an ability whose object was named rather than chosen", () => {
    const base = holding(card);
    const state: GameState = {
      ...base,
      chain: [
        {
          kind: "trigger",
          sourceId: "foe2",
          controller: "p2",
          targets: ["ally"],
          ability: {
            kind: "triggered",
            trigger: { on: "unitPlayed", subject: "enemy" },
            targetsSubject: true,
            effect: { op: "stun", targetIndex: 0 },
          },
        },
      ],
      priority: "p1",
    };
    expect(
      legalTargets(state, "p1", notSoFast.abilities[0]!.kind === "activated"
        ? notSoFast.abilities[0]!.targeting!.filters[0]!
        : { type: "spellOnChain" }),
    ).toEqual([]);
  });
});

describe("Alpha Strike — split damage equal to its Might, 1 XP per kill", () => {
  const card = { ...alphaStrike, id: "alpha" };
  const CAST: Action = {
    type: "playSpell",
    playerId: "p1",
    cardId: "alpha",
    targets: ["ally"],
  };

  it("splits as its controller places each point, and gains XP per kill", () => {
    // 4 Might: two to each of the 2 [M] units at battlefields.
    const { state } = settle(
      take(holding(card), CAST),
      scripted(["foe", "foe2", "foe", "foe2"]),
    );
    expect(state.permanents.foe).toBeUndefined();
    expect(state.permanents.foe2).toBeUndefined();
    expect(seatOf(state, "p1").xp).toBe(2);
  });

  it("counts only what it kills", () => {
    const { state } = settle(
      take(holding(card), CAST),
      scripted(["foe", "foe", "foe", "foe2"]),
    );
    expect(state.permanents.foe).toBeUndefined();
    expect(state.permanents.foe2?.damage).toBe(1);
    expect(seatOf(state, "p1").xp).toBe(1);
  });

  it("never reaches a unit in a base", () => {
    const { state } = settle(take(holding(card), CAST));
    expect(state.permanents.homebody?.damage).toBe(0);
  });

  /** R355.14.h's example — the Might is read on resolution. */
  it("deals the Might the unit has when it resolves", () => {
    const base = holding(card);
    const state: GameState = {
      ...base,
      modifiers: [
        {
          id: "shrink",
          targetId: "ally",
          modification: { layer: "arithmetic", op: "addMight", amount: -3 },
          duration: "thisTurn",
        },
      ],
    };
    const { state: after } = settle(take(state, CAST), scripted(["foe"]));
    expect(after.permanents.foe?.damage).toBe(1);
    expect(seatOf(after, "p1").xp).toBe(0);
  });
});

describe("Onslaught — +6 [M] this turn, [Flow] [4]", () => {
  const card = { ...onslaught, id: "onslaught" };

  it("gives a unit +6", () => {
    const { state } = settle(
      take(holding(card), {
        type: "playSpell",
        playerId: "p1",
        cardId: "onslaught",
        targets: ["ally"],
      }),
    );
    expect(mightOf(state, "ally")).toBe(10);
  });

  /** R829.1.b — from the trash for [4], then banished. */
  it("plays from the trash for its Flow cost, then is banished", () => {
    const state = holding(card, {
      hand: [],
      trash: ["onslaught"],
      runePool: pool({ energy: 4 }),
    });
    const { state: after } = settle(
      take(state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "onslaught",
        targets: ["ally"],
        playFrom: 0,
      }),
    );
    expect(mightOf(after, "ally")).toBe(10);
    expect(seatOf(after, "p1").banished).toContain("onslaught");
  });
});

describe("Grove of the God-Willow — when you hold here, draw 1", () => {
  it("draws on a hold", () => {
    const here: Location = { kind: "battlefield", id: "grove" };
    const base = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { mainDeck: ["d2"] },
      cards: [{ ...groveOfTheGodWillow, id: "grove" }, unit("holder"), unit("d1"), unit("d2")],
      permanents: [{ cardId: "holder", controller: "p1", location: here }],
      battlefields: [["grove", "p1"], "bf-south"],
    });
    const state: GameState = { ...base, turn: { player: "p2", phase: "main", number: 2 } };
    const { state: after } = settle(take(state, { type: "endTurn", playerId: "p2" }));
    // R470 scored the hold as well; the draw is the Grove's.
    expect(seatOf(after, "p1").hand).toContain("d1");
  });
});

// ---------------------------------------------------------------------------
// The sideboard.
// ---------------------------------------------------------------------------

describe("Disarming Rake — when you play me, you may kill a gear", () => {
  it("kills the chosen gear", () => {
    const state = makeState({
      p1: { hand: ["rake"], runePool: RICH },
      cards: [
        { ...disarmingRake, id: "rake" },
        { ...unit("trinket"), type: "gear" as const },
      ],
      permanents: [{ cardId: "trinket", controller: "p2", location: P2_BASE }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const { state: after } = settle(
      take(state, {
        type: "playUnitFromHand",
        playerId: "p1",
        cardId: "rake",
        destination: P1_BASE,
      }),
    );
    expect(after.permanents.trinket).toBeUndefined();
    expect(seatOf(after, "p2").trash).toContain("trinket");
  });
});

describe("Fiora, Peerless — double my Might when I fight one on one", () => {
  function attack(defenders: number): GameState {
    let current = makeState({
      p1: { mainDeck: ["d1"] },
      p2: { runePool: RICH, mainDeck: ["d2"] },
      cards: [
        { ...fioraPeerless, id: "fiora" },
        unit("wall", { might: 5 }),
        unit("wall2", { might: 1 }),
        unit("d1"),
        unit("d2"),
      ],
      permanents: [
        { cardId: "fiora", controller: "p2", location: P2_BASE },
        { cardId: "wall", controller: "p1", location: NORTH },
        ...(defenders > 1
          ? [{ cardId: "wall2", controller: "p1" as const, location: NORTH }]
          : []),
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    current = { ...current, turn: { player: "p2", phase: "main", number: 2 } };
    let step = take(current, {
      type: "standardMove",
      playerId: "p2",
      cardId: "fiora",
      destination: NORTH,
    });
    for (let guard = 0; guard < 12 && step.state.showdown !== null; guard += 1) {
      step = take(step.state, { type: "passFocus", playerId: step.state.showdown.focus });
    }
    return settle(step).state;
  }

  it("wins a one-on-one it would have lost at 3 Might", () => {
    const state = attack(1);
    // 6 Might against 5: the wall dies and Fiora survives.
    expect(state.permanents.wall).toBeUndefined();
    expect(state.permanents.fiora).toBeDefined();
  });

  it("does not double against two defenders", () => {
    const state = attack(2);
    expect(state.permanents.fiora).toBeUndefined();
  });
});

describe("Decree of Focus — a friendly unit menaced by Fury gets +4", () => {
  const card = { ...decreeOfFocus, id: "decree" };
  const fury = (id: string): CardInstance => unit(id, { might: 3, domains: ["fury"] });
  const FILTER = { type: "unit" as const, controller: "friendly" as const, menacedByDomain: "fury" as const };

  it("chooses a unit in combat with an enemy Fury unit", () => {
    const state = makeState({
      cards: [card, unit("mine", { might: 2 }), fury("brute")],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH, designation: "defender" },
        { cardId: "brute", controller: "p2", location: NORTH, designation: "attacker" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    expect(legalTargets(state, "p1", FILTER)).toEqual(["mine"]);
  });

  it("does not choose one fighting a unit of another domain", () => {
    const state = makeState({
      cards: [card, unit("mine", { might: 2 }), unit("calmOne", { domains: ["calm"] })],
      permanents: [
        { cardId: "mine", controller: "p1", location: NORTH, designation: "defender" },
        { cardId: "calmOne", controller: "p2", location: NORTH, designation: "attacker" },
      ],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    expect(legalTargets(state, "p1", FILTER)).toEqual([]);
  });

  it("chooses a unit an enemy Fury spell is choosing, and pumps it", () => {
    const base = makeState({
      p1: { hand: ["decree"], runePool: RICH },
      cards: [
        card,
        unit("mine", { might: 2 }),
        { ...unit("bolt", { domains: ["fury"] }), type: "spell" as const },
      ],
      permanents: [{ cardId: "mine", controller: "p1", location: NORTH }],
      battlefields: [["bf-north", "p1"], "bf-south"],
    });
    const state: GameState = {
      ...base,
      chain: [{ kind: "spell", cardId: "bolt", controller: "p2", targets: ["mine"] }],
      priority: "p1",
    };
    expect(legalTargets(state, "p1", FILTER)).toEqual(["mine"]);
    const { state: after } = settle(
      take(state, {
        type: "playSpell",
        playerId: "p1",
        cardId: "decree",
        targets: ["mine"],
      }),
    );
    // The Decree resolved first (R340.1); the bolt is a blank that does nothing.
    expect(mightOf(after, "mine")).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// Whole games.
// ---------------------------------------------------------------------------

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function whoActs(state: GameState): PlayerId {
  if (state.pending !== null) return state.pending.player;
  if (state.chain.length > 0 && state.priority !== null) return state.priority;
  if (state.showdown !== null) return state.showdown.focus;
  return state.turn.player;
}

/** `playthrough.test.ts`'s driver: uniform over `legalActions`, invariants checked. */
function play(
  seed: number,
  maxSteps: number,
  decks: [number, number],
): { state: GameState; stuck: boolean } {
  const started = startGame(matchup({ decks, seed }));
  if (!started.ok) throw new Error(`setup failed: ${JSON.stringify(started.errors)}`);
  let state = started.state;
  const rand = lcg(seed);
  for (let steps = 0; state.winner === null && steps < maxSteps; steps += 1) {
    const actor = whoActs(state);
    let options = legalActions(state, actor);
    if (options.length === 0) {
      options = legalActions(state, actor === "p1" ? "p2" : "p1");
      if (options.length === 0) return { state, stuck: true };
    }
    const action = chooseAction(state, options, rand);
    if (action === undefined) return { state, stuck: true };
    const before = state;
    const result = applyAction(state, action);
    if (!result.ok) {
      throw new Error(
        `legalActions offered an illegal action: ${JSON.stringify(action)} → ${result.reason}`,
      );
    }
    state = result.state;
    checkInvariants(state, action, before);
  }
  return { state, stuck: false };
}

describe("full games with the Master Yi deck", () => {
  const seeds = [1, 2];
  for (const against of [0, 1, 2, 3, 4, 5, 6]) {
    it.each(seeds)(`against list ${against}, seed %i`, (seed) => {
      const { state, stuck } = play(seed, 4000, [YI_AT, against]);

      expect(stuck).toBe(false);
      expect(state.winner).not.toBeNull();
      expect(state.pending).toBeNull();
    });
  }
});

/**
 * Star Spring — "they may move *another* unit they control here to its base".
 * The source is the battlefield, so "another" means other than the unit just
 * played. It used to exclude only the battlefield, and the bot played Master
 * Yi there and sent Yi himself straight back home.
 */
describe("Star Spring — moves another unit, never the one just played", () => {
  it("offers the unit already there, not the newcomer", () => {
    const here: Location = { kind: "battlefield", id: "ss" };
    let state = makeState({
      p1: { hand: ["newbie"], runePool: pool({ energy: 9 }), mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"] },
      cards: [{ ...starSpring, id: "ss" }, unit("newbie"), unit("old"), unit("d1"), unit("e1")],
      permanents: [{ cardId: "old", controller: "p1", location: here }],
      battlefields: [["ss", "p1"]],
    });
    const played = applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "newbie", destination: here });
    if (!played.ok) throw new Error(played.reason);
    state = played.state;
    let offered: string[] | null = null;
    for (let guard = 0; guard < 20 && offered === null; guard += 1) {
      const prompt = state.pending?.prompt;
      if (prompt?.kind === "chooseTargets") {
        offered = [...prompt.legal];
        break;
      }
      const next =
        state.pending !== null
          ? legalActions(state, state.pending.player).find((a) => a.type === "decide" && (a as { perform?: boolean }).perform !== false)
          : state.priority !== null
            ? ({ type: "passPriority", playerId: state.priority } as Action)
            : undefined;
      if (next === undefined) break;
      const res = applyAction(state, next);
      if (!res.ok) throw new Error(res.reason);
      state = res.state;
    }
    expect(offered).not.toBeNull();
    expect(offered).toContain("old");
    expect(offered).not.toContain("newbie");
  });
});

/**
 * R323.8 — a contested battlefield gets its showdown in the next cleanup. A
 * unit Ambushed onto an enemy's Star Spring, with no other friendly unit there
 * for Star Spring to move, had its "yes" dropped (nothing to choose) and no
 * cleanup ran after: no showdown opened, the turn ended Contested, and the
 * defender scored a hold on it. Found in a logged game, seed 676922552.
 */
describe("a trigger dropped for want of a target still lets the showdown open", () => {
  it("opens the showdown at the contested Star Spring", () => {
    const here: Location = { kind: "battlefield", id: "ss" };
    let state = makeState({
      p1: { hand: ["raider"], runePool: pool({ energy: 9, universalPower: 3 }), mainDeck: ["d1"] },
      p2: { mainDeck: ["e1"] },
      cards: [{ ...starSpring, id: "ss" }, { ...rengarTrophyHunter, id: "raider" }, unit("guard", { might: 2 }), unit("d1"), unit("e1")],
      permanents: [{ cardId: "guard", controller: "p2", location: here }],
      battlefields: [["ss", "p2"]],
    });
    const played = applyAction(state, { type: "playUnitFromHand", playerId: "p1", cardId: "raider", destination: here });
    if (!played.ok) throw new Error(played.reason);
    state = played.state;
    for (let guard = 0; guard < 20 && state.showdown === null; guard += 1) {
      const next =
        state.pending !== null
          ? legalActions(state, state.pending.player).find((a) => a.type === "decide" && (a as { perform?: boolean }).perform !== false)
          : state.priority !== null && state.chain.length > 0
            ? ({ type: "passPriority", playerId: state.priority } as Action)
            : undefined;
      if (next === undefined) break;
      const res = applyAction(state, next);
      if (!res.ok) throw new Error(res.reason);
      state = res.state;
    }
    expect(state.showdown?.battlefieldId).toBe("ss");
  });
});
