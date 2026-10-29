/**
 * Calm cards from Spiritforged (SFD) that no built-in deck list uses. Like the
 * other Calm sets they live in the collection (`collection.ts`);
 * `tests/calm-sfd.test.ts` fires every ability here and records it in the
 * ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  additionalCost,
  addPower,
  attachSelf,
  buff,
  channel,
  chosenCost,
  createToken,
  dealDamage,
  draw,
  exhaust,
  exhaustSelf,
  heal,
  kill,
  modifyMight,
  moveUnit,
  onSource,
  passive,
  ready,
  readyRunes,
  recall,
  repeat,
  seq,
  swapLocations,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const navoriScout: CardInstance = {
  id: "navori-scout",
  name: "Navori Scout",
  tags: ["Yordle", "Ionia"],
  text: "[Deflect]",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [],
};

export const simianAncestor: CardInstance = {
  id: "simian-ancestor",
  name: "Simian Ancestor",
  tags: ["Ionia"],
  text: "When you buff me, ready me.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "buffed", subject: "self" }, effect: { op: "readySelf" } }],
};

export const ribbonDancer: CardInstance = {
  id: "ribbon-dancer",
  name: "Ribbon Dancer",
  tags: ["Ionia"],
  text: "When I move to a battlefield, give another friendly unit +1 [M] this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: modifyMight(1, "thisTurn"),
    },
  ],
};

export const apprenticeSmith: CardInstance = {
  id: "apprentice-smith",
  name: "Apprentice Smith",
  tags: ["Freljord"],
  text: "When I move, reveal the top card of your Main Deck. If it's a gear, draw it. Otherwise, recycle it.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: { op: "revealTopDrawIf", cardType: "gear" } }],
};

export const royalEntourage: CardInstance = {
  id: "royal-entourage",
  name: "Royal Entourage",
  tags: ["Shurima"],
  text: "When you play me, ready or exhaust a legend.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      // "A legend" is either player's (R107.4.c); the choice of which, and of
      // ready or exhaust, is one of four modes.
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: { op: "setLegend", who: "you", exhausted: false },
      modes: [
        { effect: { op: "setLegend", who: "you", exhausted: false } },
        { effect: { op: "setLegend", who: "you", exhausted: true } },
        { effect: { op: "setLegend", who: "opponent", exhausted: false } },
        { effect: { op: "setLegend", who: "opponent", exhausted: true } },
      ],
    },
  ],
};

export const guardianOfThePassage: CardInstance = {
  id: "guardian-of-the-passage",
  name: "Guardian of the Passage",
  tags: ["Spirit", "Shadow Isles"],
  text: "When I hold, you may return a unit or gear from your trash to your hand.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      optional: true,
      effect: { op: "returnFromTrash", count: 1, cardType: "unit", orCardType: "gear" },
    },
  ],
};

export const tiannaCrownguard: CardInstance = {
  id: "tianna-crownguard",
  name: "Tianna Crownguard",
  tags: ["Elite", "Demacia"],
  text: "[Deflect] While I'm at a battlefield, opponents can't gain points.",
  type: "unit",
  cost: cost(7, "calm", 2),
  might: 4,
  domains: ["calm"],
  keywords: ["deflect"],
  // Text as erratad: "gain" rather than "score", so points from abilities too.
  abilities: [{ kind: "restrictionAura", what: "score", affects: "enemy", anyPoints: true, when: { kind: "sourceAtBattlefield" } }],
};

export const legionQuartermaster: CardInstance = {
  id: "legion-quartermaster",
  name: "Legion Quartermaster",
  tags: ["Trifarian", "Noxus"],
  text: "As an additional cost to play me, return a friendly gear to its owner's hand.",
  type: "unit",
  cost: cost(3),
  might: 4,
  domains: ["calm"],
  keywords: [],
  // R356.2.a.1 — no "may", so it is mandatory: no friendly gear, no play.
  abilities: [additionalCost(chosenCost("returnToHand", { type: "gear", controller: "friendly" }), false)],
};

const forge: Effect = { op: "lookAtTop", count: 4, keep: 1, optional: true, onlyType: "gear" };

export const ornnBlacksmith: CardInstance = {
  id: "ornn-blacksmith",
  name: "Ornn, Blacksmith",
  supertypes: ["champion"],
  tags: ["Ornn", "Freljord"],
  text: "When you play me or when I hold, look at the top 4 cards of your Main Deck. You may reveal a gear from among them and draw it. Then recycle the rest.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: forge },
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: forge },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const desertsCall: CardInstance = {
  id: "deserts-call",
  name: "Desert's Call",
  text: "[Repeat] [2] Play a 2 [M] Sand Soldier unit token.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  abilities: [repeat({ energy: 2 }), activated([], createToken("sandSoldier"))],
};

export const feralStrength: CardInstance = {
  id: "feral-strength",
  name: "Feral Strength",
  text: "[Reaction] [Repeat] [2] Give a unit +2 [M] this turn.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    repeat({ energy: 2 }),
    { kind: "activated", timing: "reaction", costs: [], targeting: { filters: [{ type: "unit" }] }, effect: modifyMight(2, "thisTurn") },
  ],
};

export const defiantDance: CardInstance = {
  id: "defiant-dance",
  name: "Defiant Dance",
  supertypes: ["signature"],
  tags: ["Irelia"],
  text: "[Reaction] Give a unit +2 [M] this turn and another unit -2 [M] this turn.",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 1, power: {}, anyPower: 1 },
  domains: ["calm", "chaos"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }, { type: "unit" }] },
      effect: seq(modifyMight(2, "thisTurn", {}, 0), modifyMight(-2, "thisTurn", {}, 1)),
    },
  ],
};

export const counterStrike: CardInstance = {
  id: "counter-strike",
  name: "Counter Strike",
  supertypes: ["signature"],
  tags: ["Jax"],
  text: "[Reaction] Choose a unit. The next time that unit would be dealt damage this turn, prevent it. Draw 1.",
  type: "spell",
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["calm", "body"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: seq({ op: "preventDamage", amount: "all", from: "any", duration: "thisTurn", targetIndex: 0, once: true }, draw(1)),
    },
  ],
};

export const emperorsDivide: CardInstance = {
  id: "emperors-divide",
  name: "Emperor's Divide",
  text: "[Hidden] [Action] Move any number of friendly units at a battlefield to their base.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "battlefield" }] },
      effect: { op: "moveFriendlyHomeFrom", battlefieldIndex: 0 },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const heartOfDarkIce: CardInstance = {
  id: "heart-of-dark-ice",
  name: "Heart of Dark Ice",
  text: "Exhaust: Give a unit +3 [M] this turn.",
  type: "gear",
  cost: cost(3, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [{ ...activated([exhaustSelf], modifyMight(3, "thisTurn")), targeting: { filters: [{ type: "unit" }] } }],
};

export const sealOfFocus: CardInstance = {
  id: "seal-of-focus",
  name: "Seal of Focus",
  text: "Exhaust: [Reaction] [Add] [Calm].",
  type: "gear",
  cost: cost(0, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [activated([exhaustSelf], addPower("calm", 1), "reaction")],
};

export const poroSnax: CardInstance = {
  id: "poro-snax",
  name: "Poro Snax",
  text: "When you play this, draw 1. [1][Calm], Exhaust, Kill this: Draw 1.",
  type: "gear",
  cost: cost(1, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R383.4.a.4 — `unitPlayed` reports gear entering too.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) },
    activated([{ kind: "pay", cost: cost(1, "calm", 1) }, exhaustSelf, { kind: "killSelf" }], draw(1)),
  ],
};

export const doransShield: CardInstance = {
  id: "dorans-shield",
  name: "Doran's Shield",
  tags: ["Equipment"],
  text: "[Equip] [Calm] (+1 [M]) [Tank]",
  type: "gear",
  cost: cost(1),
  domains: ["calm"],
  keywords: [],
  attachment: { mightBonus: 1, keywords: ["tank"] },
  abilities: [equip(cost(0, "calm", 1))],
};

export const steraksGage: CardInstance = {
  id: "steraks-gage",
  name: "Sterak's Gage",
  tags: ["Equipment"],
  text: "[Quick-Draw] [Equip] [Calm] (+3 [M])",
  type: "gear",
  cost: cost(3, "calm", 2),
  domains: ["calm"],
  // R819.1.d — [Quick-Draw] carries its [Reaction] and its attach-on-play.
  keywords: ["quickDraw"],
  attachment: { mightBonus: 3 },
  abilities: [equip(cost(0, "calm", 1))],
};

export const guardianAngel: CardInstance = {
  id: "guardian-angel",
  name: "Guardian Angel",
  tags: ["Equipment"],
  text: "[Equip] [Calm] (+1 [M]) If I would die, kill Guardian Angel instead. Heal me, exhaust me, and recall me.",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  attachment: {
    mightBonus: 1,
    abilities: [
      {
        // R369 — "I" is the unit (R434.1.c); the replacement kills its source.
        kind: "replacement",
        on: "dies",
        scope: { target: "self" },
        instead: seq(onSource(kill(0)), heal(0), exhaust(0), recall(0)),
      },
    ],
  },
  abilities: [equip(cost(0, "calm", 1))],
};

// ---------------------------------------------------------------------------
// Equipment that does more, and the champions built around it.
// ---------------------------------------------------------------------------

/** "[Equip] [A]" — the Ornn signatures. */
const ANY = { energy: 0, power: {}, anyPower: 1 };
/** One pip of each of Calm and Mind (mechanic-survey.md). */
const CALM_MIND = (energy: number): Cost => ({ energy, power: { calm: 1, mind: 1 }, anyPower: 0 });

export const brutalizer: CardInstance = {
  id: "brutalizer",
  name: "Brutalizer",
  tags: ["Equipment"],
  text: "[Equip] [Calm] (+1 [M]) If this was attached to me this turn, I have an additional +2 [M].",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  attachment: { mightBonus: 1, bonusIfAttachedThisTurn: 2 },
  abilities: [equip(cost(0, "calm", 1))],
};

export const svellsongur: CardInstance = {
  id: "svellsongur",
  name: "Svellsongur",
  tags: ["Equipment"],
  text: "[Equip] [1][Calm] As this is attached to a unit, copy that unit's text to this Equipment's effect text for as long as this is attached to it.",
  type: "gear",
  cost: cost(3, "calm", 1),
  domains: ["calm"],
  keywords: [],
  attachment: { copiesHostText: true },
  abilities: [equip(cost(1, "calm", 1))],
};

export const forgefireCape: CardInstance = {
  id: "forgefire-cape",
  name: "Forgefire Cape",
  supertypes: ["signature"],
  tags: ["Ornn", "Equipment"],
  text: "[Unique] [Equip] [A] (+3 [M]) When I attack or defend, deal 2 to all enemy units here.",
  type: "gear",
  cost: CALM_MIND(4),
  domains: ["calm", "mind"],
  keywords: ["unique"],
  attachment: {
    mightBonus: 3,
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "designated", subject: "self" },
        effect: { op: "eachUnitHere", controller: "enemy", effect: dealDamage(2, 0) },
      },
    ],
  },
  abilities: [equip(ANY)],
};

export const rabadonsDeathcrown: CardInstance = {
  id: "rabadons-deathcrown",
  name: "Rabadon's Deathcrown",
  supertypes: ["signature"],
  tags: ["Ornn", "Equipment"],
  text: "[Unique] [Equip] [A] (+3 [M]) Your spells and abilities deal 3 Bonus Damage (while this is attached).",
  type: "gear",
  cost: CALM_MIND(4),
  domains: ["calm", "mind"],
  keywords: ["unique"],
  attachment: { mightBonus: 3, bonusDamage: 3 },
  abilities: [equip(ANY)],
};

export const shurelyasRequiem: CardInstance = {
  id: "shurelyas-requiem",
  name: "Shurelya's Requiem",
  supertypes: ["signature"],
  tags: ["Ornn", "Equipment"],
  text: "[Unique] [Equip] [A] (+2 [M]) When you play this, ready your units. Your units here have [Ganking].",
  type: "gear",
  cost: CALM_MIND(4),
  domains: ["calm", "mind"],
  keywords: ["unique"],
  attachment: {
    mightBonus: 2,
    abilities: [passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "ganking" })],
  },
  abilities: [
    equip(ANY),
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: ready(0) },
    },
  ],
};

export const apheliosExalted: CardInstance = {
  id: "aphelios-exalted",
  name: "Aphelios, Exalted",
  supertypes: ["champion"],
  tags: ["Aphelios", "Mount Targon"],
  text: "When you attach an Equipment to me, choose one that hasn't been chosen this turn — Ready 2 runes. / Channel 1 rune exhausted. / Buff a friendly unit.",
  type: "unit",
  cost: cost(4, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "attachedTo", subject: "self" },
      effect: readyRunes(2),
      distinctModes: true,
      modes: [
        { effect: readyRunes(2) },
        { effect: channel(1, { exhausted: true }) },
        { effect: buff(0), targeting: { filters: [{ type: "unit", controller: "friendly" }] } },
      ],
    },
  ],
};

export const jaxUnmatched: CardInstance = {
  id: "jax-unmatched",
  name: "Jax, Unmatched",
  supertypes: ["champion"],
  tags: ["Jax", "Icathia"],
  text: "[Deflect] Your Equipment everywhere have [Quick-Draw].",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "handKeyword", keyword: "quickDraw", tag: "Equipment" })],
};

export const azirAscendant: CardInstance = {
  id: "azir-ascendant",
  name: "Azir, Ascendant",
  supertypes: ["champion"],
  tags: ["Bird", "Azir", "Shurima"],
  text: "[Calm]: [Action] — Choose a unit you control. Move me to its location and it to my original location. If it's equipped, you may attach one of its Equipment to me. Use only once per turn.",
  type: "unit",
  cost: cost(6, "calm", 1),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [{ kind: "pay", cost: cost(0, "calm", 1) }],
      usesPerTurn: 1,
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: seq(swapLocations(0), { op: "takeEquipmentFrom", targetIndex: 0 }),
    },
  ],
};

export const arise: CardInstance = {
  id: "arise",
  name: "Arise!",
  supertypes: ["signature"],
  tags: ["Azir"],
  // Spiritforged errata (2026-01-14): "Then do this: Ready up to two of them."
  // The most it can (identical tokens, and a ready unit is never worse off);
  // the "do this" is resolved inline (mechanic-survey.md).
  text: "Play a 2 [M] Sand Soldier unit token for each Equipment you control. Then do this: Ready up to two of them.",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 6, power: {}, anyPower: 1 },
  domains: ["calm", "order"],
  keywords: [],
  abilities: [activated([], { op: "soldiersPerEquipment", ready: 2 })],
};

export const jannaSavior: CardInstance = {
  id: "janna-savior",
  name: "Janna, Savior",
  supertypes: ["champion"],
  tags: ["Janna", "Zaun"],
  text: "[Reaction] When you play me, heal your units here, then move up to one enemy unit from here to its base.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 3,
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // "Up to one" (Spiritforged errata, 2026-01-14): optional, so the
      // healing happens with no enemy here to move, or none chosen.
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true, optional: true }] },
      effect: seq({ op: "eachUnitHere", controller: "friendly", effect: heal(0) }, moveUnit("base", 0)),
    },
  ],
};

export const needlesslyLargeYordle: CardInstance = {
  id: "needlessly-large-yordle",
  name: "Needlessly Large Yordle",
  tags: ["Yordle", "Bandle City"],
  text: "[Shield 5] [Tank] I cost [2][Calm] less for each point you scored from holding this turn.",
  type: "unit",
  cost: cost(10, "calm", 3),
  might: 5,
  shield: 5,
  domains: ["calm"],
  keywords: ["shield", "tank"],
  abilities: [{ kind: "costModifier", reduce: { energy: 2, power: { calm: 1 } }, perHoldPoint: true }],
};
