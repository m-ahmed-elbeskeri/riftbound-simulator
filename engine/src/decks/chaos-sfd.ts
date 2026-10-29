/**
 * Chaos cards from Spiritforged (SFD) that no built-in deck list uses.
 * Registered in `collection.ts`; `tests/chaos-sfd.test.ts` fires every ability
 * here and records it in the ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  attachSelf,
  createToken,
  discard,
  draw,
  lookAtTop,
  modifyMight,
  onSource,
  passive,
  ready,
  repeat,
  returnToHand,
  scorePoint,
  seq,
  ifThen,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const ANY: Cost = { energy: 0, power: {}, anyPower: 1 };
const played = { on: "unitPlayed", subject: "self" } as const;

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});
/** "When I conquer" on the equipped unit (R471.2.a). */
const onConquer = (effect: Effect): Ability => ({
  kind: "triggered",
  trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
  effect,
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const ancientWarmonger: CardInstance = {
  id: "ancient-warmonger",
  name: "Ancient Warmonger",
  tags: ["Spirit", "Noxus"],
  text: "[Accelerate] I have [Assault] equal to the number of enemy units here.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["chaos"],
  keywords: ["accelerate"],
  // R813 — each [Assault] is +1 Might while attacking, so the count is added
  // as Might under the same condition.
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMightPer", amount: 1, count: { controller: "enemy", here: true } }, { when: "attacking" })],
};

export const beastBelow: CardInstance = {
  id: "beast-below",
  name: "Beast Below",
  tags: ["Bilgewater"],
  text: "When you play me, return another friendly unit and an enemy unit to their owners' hands.",
  type: "unit",
  cost: cost(7, "chaos", 2),
  might: 8,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", excludeSource: true, optional: true },
          { type: "unit", controller: "enemy", optional: true },
        ],
      },
      effect: seq(returnToHand(0), returnToHand(1)),
    },
  ],
};

export const blackMarketBroker: CardInstance = {
  id: "black-market-broker",
  name: "Black Market Broker",
  tags: ["Zaun"],
  text: "When you play a card from face down, play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true }, effect: createToken("gold", 1) }],
};

export const corruptEnforcer: CardInstance = {
  id: "corrupt-enforcer",
  name: "Corrupt Enforcer",
  tags: ["Piltover"],
  text: "When I move to a battlefield, discard 1. When I win a combat, draw 1.",
  type: "unit",
  cost: cost(3, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitMoved", subject: "self", to: "battlefield" }, effect: discard(1) },
    { kind: "triggered", trigger: { on: "combatWon", subject: "self" }, effect: draw(1) },
  ],
};

export const dravenAudacious: CardInstance = {
  id: "draven-audacious",
  name: "Draven, Audacious",
  supertypes: ["champion"],
  tags: ["Draven", "Noxus"],
  text: "[Deflect] The first time I win a combat each turn, you score 1 point. When I die in combat, choose an opponent. They score 1 point.",
  type: "unit",
  cost: cost(6, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: ["deflect"],
  abilities: [
    { kind: "triggered", trigger: { on: "combatWon", subject: "self" }, oncePerTurn: true, effect: scorePoint(1) },
    { kind: "triggered", trigger: { on: "permanentKilled", subject: "self", inCombat: true }, effect: { op: "asOpponent", effect: scorePoint(1) } },
  ],
};

export const faePorter: CardInstance = {
  id: "fae-porter",
  name: "Fae Porter",
  tags: ["Fae", "Ionia"],
  text: "When I move to a battlefield, you may pay [Chaos] to move a unit you control to the same battlefield.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "chaos", 1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: { op: "moveUnit", to: "sourceLocation", targetIndex: 0 },
    },
  ],
};

export const harpoonSquad: CardInstance = {
  id: "harpoon-squad",
  name: "Harpoon Squad",
  tags: ["Pirate", "Bilgewater"],
  text: "When I move from a battlefield, give me +2 [M] this turn.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "self", fromBattlefield: true }, effect: onSource(modifyMight(2, "thisTurn")) }],
};

export const ireliaGraceful: CardInstance = {
  id: "irelia-graceful",
  name: "Irelia, Graceful",
  supertypes: ["champion"],
  tags: ["Irelia", "Ionia"],
  text: "Your spells that choose me cost [1] or [A] less.",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  // "[1] or [A]": the Energy whenever the spell has any, the [A] otherwise
  // (`either`; mechanic-survey.md records that the choice is made for you).
  abilities: [
    { kind: "costAura", affects: "friendly", match: { type: "spell", choosingSource: true }, reduce: { energy: 1, anyPower: 1 }, either: true },
  ],
};

export const jaeMedarda: CardInstance = {
  id: "jae-medarda",
  name: "Jae Medarda",
  tags: ["Noxus"],
  text: "When you choose me with a spell, draw 1.",
  type: "unit",
  cost: cost(5, "chaos", 2),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitChosen", subject: "self", bySpell: true }, effect: draw(1) }],
};

export const loyalPup: CardInstance = {
  id: "loyal-pup",
  name: "Loyal Pup",
  tags: ["Dog", "Bandle City"],
  text: "When you defend at a battlefield, you may move me there.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "friendly", designation: "defender" },
      optional: true,
      targetsSubject: true,
      effect: { op: "moveSourceToUnit", targetIndex: 0 },
    },
  ],
};

export const masterBingwen: CardInstance = {
  id: "master-bingwen",
  name: "Master Bingwen",
  tags: ["Ionia"],
  text: "[Weaponmaster]",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["chaos"],
  keywords: ["weaponmaster"],
  abilities: [],
};

export const overzealousFan: CardInstance = {
  id: "overzealous-fan",
  name: "Overzealous Fan",
  tags: ["Noxus"],
  text: "When I defend, you may kill me to move an attacking unit to its base.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // "Kill me" is paid as the effect's first step (mechanic-survey.md).
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "defender" },
      optional: true,
      targeting: { filters: [{ type: "unit", designation: "attacker" }] },
      // A Fan that is gone before this resolves, or whose death is replaced,
      // was not killed, so the attacker stays (R383.3.b.1).
      effect: ifThen(
        { kind: "sourceOnBoard" },
        seq({ op: "killSelf" }, ifThen({ kind: "not", of: { kind: "sourceOnBoard" } }, { op: "moveUnit", to: "base", targetIndex: 0 })),
      ),
    },
  ],
};

export const sivirMercenary: CardInstance = {
  id: "sivir-mercenary",
  name: "Sivir, Mercenary",
  supertypes: ["champion"],
  tags: ["Sivir", "Shurima"],
  text: "[Accelerate] If you've spent at least [A][A] this turn, I have +2 [M] and [Ganking].",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: ["accelerate"],
  abilities: [
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "powerSpentAtLeast", amount: 2 }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "powerSpentAtLeast", amount: 2 }),
  ],
};

export const windsinger: CardInstance = {
  id: "windsinger",
  name: "Windsinger",
  tags: ["Ionia"],
  text: "[Hidden] When you play me, you may return another unit at a battlefield with 3 [M] or less to its owner's hand.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      optional: true,
      targeting: { filters: [{ type: "unit", location: "battlefield", maxMight: 3, excludeSource: true }] },
      effect: returnToHand(0),
    },
  ],
};

export const vexCheerless: CardInstance = {
  id: "vex-cheerless",
  name: "Vex, Cheerless",
  supertypes: ["champion"],
  tags: ["Yordle", "Vex", "Shadow Isles"],
  text: "While I'm in combat, friendly spells cost [1][A] less to a minimum of [1], and enemy spells cost [1][A] more.",
  type: "unit",
  cost: cost(5, "chaos", 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "costAura",
      affects: "friendly",
      match: { type: "spell" },
      reduce: { energy: 1, anyPower: 1 },
      minimum: { energy: 1 },
      when: { kind: "sourceInCombat" },
    },
    { kind: "costAura", affects: "enemy", match: { type: "spell" }, increase: { energy: 1, anyPower: 1 }, when: { kind: "sourceInCombat" } },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const arcaneShift: CardInstance = {
  id: "arcane-shift",
  name: "Arcane Shift",
  supertypes: ["signature"],
  tags: ["Ezreal"],
  text: "[Action] Banish a friendly unit, then its owner plays it, ignoring its cost. Deal 3 to an enemy unit at a battlefield. Banish this.",
  type: "spell",
  cost: { energy: 3, power: {}, anyPower: 1 },
  domains: ["mind", "chaos"],
  keywords: ["action"],
  abilities: [
    {
      // Played back where it stood (Temporal Breach's reading).
      ...activated([], seq({ op: "banishThenPlay", targetIndex: 0 }, { op: "dealDamage", amount: 3, targetIndex: 1 }), "action"),
      banishThis: true,
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy", location: "battlefield" }] },
    },
  ],
};

export const calledShot: CardInstance = {
  id: "called-shot",
  name: "Called Shot",
  text: "[Action] [Repeat] [Chaos] Look at the top 2 cards of your Main Deck. Draw one and recycle the other.",
  type: "spell",
  cost: cost(0, "chaos", 1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [repeat(cost(0, "chaos", 1)), activated([], lookAtTop(2, 1), "action")],
};

export const downwell: CardInstance = {
  id: "downwell",
  name: "Downwell",
  text: "Return all units and gear to their owners' hands.",
  type: "spell",
  cost: cost(8, "chaos", 2),
  domains: ["chaos"],
  keywords: [],
  abilities: [activated([], { op: "eachUnitHere", anywhere: true, includeGear: true, effect: returnToHand(0) })],
};

export const factoryRecall: CardInstance = {
  id: "factory-recall",
  name: "Factory Recall",
  text: "[Action] Return a gear to its owner's hand.",
  type: "spell",
  cost: cost(1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [{ ...activated([], returnToHand(0), "action"), targeting: { filters: [{ type: "gear" }] } }],
};

export const onTheHunt: CardInstance = {
  id: "on-the-hunt",
  name: "On the Hunt",
  supertypes: ["signature"],
  tags: ["Sivir"],
  text: "Ready your units.",
  type: "spell",
  cost: { energy: 1, power: { body: 1, chaos: 1 }, anyPower: 0 },
  domains: ["body", "chaos"],
  keywords: [],
  abilities: [activated([], { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: ready(0) })],
};

export const temptation: CardInstance = {
  id: "temptation",
  name: "Temptation",
  text: "[Repeat] [2] Move an enemy unit to a location where there's a unit with the same controller.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    repeat({ energy: 2 }),
    {
      ...activated([], { op: "moveToAllyLocation", targetIndex: 0, locationIndex: 1 }),
      targeting: { filters: [{ type: "unit", controller: "enemy" }, { type: "location", notLocationOf: 0, anyBase: true }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const cull: CardInstance = {
  id: "cull",
  name: "Cull",
  tags: ["Equipment"],
  text: "[Equip] [Chaos] (+1 [M]) When I conquer, play a Gold gear token exhausted.",
  type: "gear",
  cost: cost(1),
  domains: ["chaos"],
  keywords: [],
  attachment: { mightBonus: 1, abilities: [onConquer(createToken("gold", 1))] },
  abilities: [equip(cost(0, "chaos", 1))],
};

export const doransRing: CardInstance = {
  id: "dorans-ring",
  name: "Doran's Ring",
  tags: ["Equipment"],
  text: "[Equip] [Chaos] (+1 [M]) When I conquer, discard 1, then draw 1.",
  type: "gear",
  cost: cost(1),
  domains: ["chaos"],
  keywords: [],
  attachment: { mightBonus: 1, abilities: [onConquer(seq(discard(1), draw(1)))] },
  abilities: [equip(cost(0, "chaos", 1))],
};

export const spinningAxe: CardInstance = {
  id: "spinning-axe",
  name: "Spinning Axe",
  supertypes: ["signature"],
  tags: ["Draven", "Equipment"],
  text: "[Quick-Draw] [Equip] [A] [Temporary] (+3 [M])",
  type: "gear",
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["fury", "chaos"],
  keywords: ["quickDraw", "temporary"],
  attachment: { mightBonus: 3 },
  abilities: [equip(ANY)],
};

export const spiritWheel: CardInstance = {
  id: "spirit-wheel",
  name: "Spirit Wheel",
  text: "When you choose a friendly unit, you may pay [1] and exhaust this to draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitChosen", subject: "friendly" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }, { kind: "exhaustSelf" }],
      effect: draw(1),
    },
  ],
};
