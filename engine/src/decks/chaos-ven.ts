/**
 * Chaos cards from Vendetta (VEN) that no built-in deck list uses. Registered
 * in `collection.ts`; `tests/chaos-ven.test.ts` fires every ability here and
 * records it in the ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  additionalCost,
  banish,
  burn,
  createToken,
  discard,
  draw,
  empower,
  flow,
  forEachPlayer,
  grantKeywordFor,
  ifThen,
  modifyMight,
  paidAdditionalCost,
  passive,
  playPermission,
  returnToHand,
  seq,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { TargetFilter } from "../decisions.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const played = { on: "unitPlayed", subject: "self" } as const;
const whenEmpowered = (effect: Effect, filters?: TargetFilter[]): Ability => ({
  kind: "triggered",
  trigger: { on: "empowered", subject: "self" },
  ...(filters !== undefined ? { targeting: { filters } } : {}),
  effect,
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const gustMonk: CardInstance = {
  id: "gust-monk",
  name: "Gust Monk",
  tags: ["Yordle", "Bandle City"],
  text: "You may pay [1] as an additional cost to play me. When you play me, if you paid the additional cost, banish a card from any trash to give a unit [Assault 2] this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    additionalCost(cost(1)),
    {
      kind: "triggered",
      trigger: played,
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "unit" }] },
      effect: { op: "banishFromTrashThen", anyTrash: true, keepTargets: true, then: grantKeywordFor("assault", "thisTurn", 2) },
    },
  ],
};

export const illaoiProphet: CardInstance = {
  id: "illaoi-prophet-of-the-great-kraken",
  name: "Illaoi, Prophet of the Great Kraken",
  supertypes: ["champion"],
  tags: ["Illaoi", "Bilgewater"],
  text: "When you play me or when I score, play a 1 [M] Tentacle unit token. I have +1 [M] for each token unit you control.",
  type: "unit",
  cost: cost(6),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: played, effect: createToken("tentacle", 1) },
    // "When I score": a conquer or a hold where I stand (R471.2).
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here" }, effect: createToken("tentacle", 1) },
    passive({ target: "self" }, { layer: "arithmetic", op: "addMightPer", amount: 1, count: { controller: "friendly", tokenUnit: true } }),
  ],
};

export const kharox: CardInstance = {
  id: "kharox",
  name: "Kharox",
  tags: ["Spirit", "Shadow Isles"],
  text: "[Empower] [6][Chaos][Chaos] When I become [Empowered], choose an opponent. They [Burn 3]. Then you may do this: Choose a unit in their trash and play it, ignoring its cost.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    empower(cost(6, "chaos", 2)),
    // Played to your base, and under your control (mechanic-survey.md).
    whenEmpowered(seq({ op: "asOpponent", effect: burn(3) }, { op: "playFromOpponentTrash" })),
  ],
};

export const kinkouLifeblade: CardInstance = {
  id: "kinkou-lifeblade",
  name: "Kinkou Lifeblade",
  tags: ["Ionia"],
  text: "[Empower] [2] [Empowered] I have +1 [M] and [Ganking].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    empower(cost(2)),
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "empowered" }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "empowered" }),
  ],
};

export const maskMother: CardInstance = {
  id: "mask-mother",
  name: "Mask Mother",
  tags: ["Spirit", "Shadow Isles"],
  text: "When you discard me, you may pay [1] to give a friendly unit +2 [M] this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "cardDiscarded", subject: "self" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: modifyMight(2, "thisTurn"),
    },
  ],
};

export const melDefiantSoul: CardInstance = {
  id: "mel-defiant-soul",
  name: "Mel, Defiant Soul",
  supertypes: ["champion"],
  tags: ["Noxus", "Mel"],
  text: "[Empower] — Discard a spell. When I become [Empowered], banish an enemy unit at a battlefield with 3 [M] or less.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    empower({ kind: "chosen", does: "discard", count: 1, handType: "spell" }),
    whenEmpowered(banish(0), [{ type: "unit", controller: "enemy", location: "battlefield", maxMight: 3 }]),
  ],
};

export const minahSwiftfoot: CardInstance = {
  id: "minah-swiftfoot",
  name: "Minah Swiftfoot",
  tags: ["Ionia"],
  text: "When I move to a battlefield, choose one — Each player discards 1. Each player draws 1.",
  type: "unit",
  cost: cost(6, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      effect: forEachPlayer(draw(1, 0)),
      modes: [{ effect: forEachPlayer(discard(1, 0)) }, { effect: forEachPlayer(draw(1, 0)) }],
    },
  ],
};

export const oceanDrake: CardInstance = {
  id: "ocean-drake",
  name: "Ocean Drake",
  tags: ["Dragon", "Ionia"],
  text: "You may play me to an open battlefield. When you play me, you may return a non-Dragon unit to its owner's hand.",
  type: "unit",
  cost: cost(8, "chaos", 2),
  might: 7,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    playPermission({ kind: "openBattlefield" }),
    { kind: "triggered", trigger: played, optional: true, targeting: { filters: [{ type: "unit", notTag: "Dragon" }] }, effect: returnToHand(0) },
  ],
};

export const shadowbladeLurker: CardInstance = {
  id: "shadowblade-lurker",
  name: "Shadowblade Lurker",
  tags: ["Ionia"],
  text: "I cost [2] less for each card with my name in your trash.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "costModifier", reduce: { energy: 2 }, perOwnNameInTrash: true }],
};

export const stargazer: CardInstance = {
  id: "stargazer",
  name: "Stargazer",
  tags: ["Mount Targon"],
  text: "Spells with [Flow] you play from your trash cost [2] less, to a minimum of [1].",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "costAura", affects: "friendly", match: { type: "spell", flowFromTrash: true }, reduce: { energy: 2 }, minimum: { energy: 1 } }],
};

export const zedWithoutASound: CardInstance = {
  id: "zed-without-a-sound",
  name: "Zed, Without a Sound",
  supertypes: ["champion"],
  tags: ["Ionia", "Zed"],
  text: "When I conquer, play a 0 [M] Shadow Clone unit token to your base. [Action] [1][Chaos]: Move me and a Shadow Clone you control to each other's locations.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, effect: createToken("shadowClone", 1, { to: "base" }) },
    {
      ...activated([{ kind: "pay", cost: cost(1, "chaos", 1) }], { op: "swapLocations", targetIndex: 0 }, "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly", named: "Shadow Clone" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const deathMark: CardInstance = {
  id: "death-mark",
  name: "Death Mark",
  supertypes: ["signature"],
  tags: ["Zed"],
  text: "[Burn 3]. Play a 0 [M] Shadow Clone unit token. [Flow] [1][A][A]",
  type: "spell",
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["fury", "chaos"],
  keywords: [],
  abilities: [activated([], seq(burn(3), createToken("shadowClone", 1))), flow({ energy: 1, anyPower: 2 })],
};

export const decreeOfDiscord: CardInstance = {
  id: "decree-of-discord",
  name: "Decree of Discord",
  text: "Return any number of enemy Order units with total Might 5 or less to their owners' hands.",
  type: "spell",
  cost: cost(1, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [activated([], { op: "pickUnitsWithin", maxMight: 5, controller: "enemy", domain: "order", then: "returnToHand" })],
};

export const rebuttal: CardInstance = {
  id: "rebuttal",
  name: "Rebuttal",
  supertypes: ["signature"],
  tags: ["Mel"],
  text: "[Reaction] Choose a spell with Energy cost no more than [4]. You may pay [A]. If you do, gain control of it and you may make new choices for it. Otherwise, counter it.",
  type: "spell",
  cost: { energy: 1, power: {}, anyPower: 1 },
  domains: ["mind", "chaos"],
  keywords: ["reaction"],
  abilities: [
    // The [A] is offered as the spell is played (mechanic-survey.md).
    additionalCost({ energy: 0, power: {}, anyPower: 1 }),
    {
      ...activated([], ifThen(paidAdditionalCost, { op: "takeControlOfSpell", targetIndex: 0 }, { op: "counterSpell", targetIndex: 0 }), "reaction"),
      targeting: { filters: [{ type: "spellOnChain", maxEnergy: 4 }] },
    },
  ],
};

export const twilightStep: CardInstance = {
  id: "twilight-step",
  name: "Twilight Step",
  text: "Move a unit with 3 [M] or less. [Flow] [4][Chaos]",
  type: "spell",
  cost: cost(2, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      ...activated([], { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 }),
      targeting: { filters: [{ type: "unit", maxMight: 3 }, { type: "location", notLocationOf: 0, anyBase: true }] },
    },
    flow(cost(4, "chaos", 1)),
  ],
};

export const upFromTheDeep: CardInstance = {
  id: "up-from-the-deep",
  name: "Up from the Deep",
  text: "Play two 1 [M] Tentacle unit tokens. [Flow] [3]",
  type: "spell",
  cost: cost(3),
  domains: ["chaos"],
  keywords: [],
  abilities: [activated([], createToken("tentacle", 2)), flow({ energy: 3 })],
};

export const windAndGhosts: CardInstance = {
  id: "wind-and-ghosts",
  name: "Wind and Ghosts",
  text: "[Action] Choose a unit at a battlefield. If it has 3 [M] or less, banish it. Otherwise, return it to its owner's hand.",
  type: "spell",
  cost: cost(3, "chaos", 1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], ifThen({ kind: "targetMight", atMost: 3, targetIndex: 0 }, banish(0), returnToHand(0)), "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const forgottenRelic: CardInstance = {
  id: "forgotten-relic",
  name: "Forgotten Relic",
  text: "When you play this or at the start of your Beginning Phase, [Burn 1]. When you burn a unit this way, give a friendly unit + Might equal to the burned card's Might this turn.",
  type: "gear",
  cost: cost(5),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // The friendly unit is chosen as the trigger goes on the chain (R355.5).
    { kind: "triggered", trigger: played, targeting: { filters: [{ type: "unit", controller: "friendly", optional: true }] }, effect: { op: "burnThenPump", targetIndex: 0 } },
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      targeting: { filters: [{ type: "unit", controller: "friendly", optional: true }] },
      effect: { op: "burnThenPump", targetIndex: 0 },
    },
  ],
};
