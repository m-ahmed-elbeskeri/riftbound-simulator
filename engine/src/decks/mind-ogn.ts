/**
 * Collection cards: mind-ogn. Mind cards from Origins (OGN) that no built-in
 * deck list uses. See runs/card-todo/mind-ogn.json for the card list and
 * runs/card-todo/BRIEF.md for how this file is built; `tests/mind-ogn.test.ts`
 * fires every ability here and records it in its ledger.
 */
import {
  activated,
  addEnergy,
  addPower,
  chosenCost,
  costAura,
  dealDamage,
  draw,
  exhaustSelf,
  mightPerUnit,
  modifyMight,
  readyRunes,
  returnToHand,
  seq,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const megaMech: CardInstance = {
  id: "mega-mech",
  name: "Mega-Mech",
  tags: ["Mech", "Bandle City"],
  text: "",
  type: "unit",
  cost: cost(7),
  might: 8,
  domains: ["mind"],
  keywords: [],
  abilities: [],
};

export const avaAchiever: CardInstance = {
  id: "ava-achiever",
  name: "Ava Achiever",
  tags: ["Yordle"],
  // Origins errata (2025-10-28): "here" is for a unit only; a gear with
  // [Hidden] still goes to base (`grantedHandPlays`), a spell to the chain.
  text: "When I attack, you may pay [Mind] to play a card with [Hidden] from your hand, ignoring its cost. If it's a unit, play it here.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — the [Mind] after "you may" is the trigger's base cost. The
      // play itself is granted rather than performed (Fizz's reading): one
      // card with [Hidden], its whole cost waived, a unit sent here, taken at
      // once in this combat (mechanic-survey.md).
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "mind", 1) }],
      effect: {
        op: "grantPlayFromHand",
        keyword: "hidden",
        ignoreCost: true,
        here: true,
        anyTiming: true,
        immediate: true,
        duration: "thisTurn",
      },
    },
  ],
};

export const drMundoExpert: CardInstance = {
  id: "dr-mundo-expert",
  name: "Dr. Mundo, Expert",
  supertypes: ["champion"],
  tags: ["Dr. Mundo", "Zaun"],
  text: "My Might is increased by the number of cards in your trash. At the start of your Beginning Phase, recycle 3 from your trash.",
  type: "unit",
  cost: cost(8, "mind", 2),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    mightPerUnit(1, { trashCards: true }),
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      effect: { op: "recycleFromTrash", count: 3 },
    },
  ],
};

export const eagerApprentice: CardInstance = {
  id: "eager-apprentice",
  name: "Eager Apprentice",
  tags: ["Piltover"],
  text: "While I'm at a battlefield, the Energy costs for spells you play is reduced by [1], to a minimum of [1].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    costAura({
      affects: "friendly",
      match: { type: "spell" },
      reduce: { energy: 1 },
      minimum: { energy: 1 },
      when: { kind: "sourceAtBattlefield" },
    }),
  ],
};

export const ekkoRecurrent: CardInstance = {
  id: "ekko-recurrent",
  name: "Ekko, Recurrent",
  supertypes: ["champion"],
  tags: ["Ekko", "Zaun"],
  text: "[Accelerate] [Deathknell] — Recycle me to ready your runes.",
  type: "unit",
  cost: cost(5, "mind", 1),
  might: 5,
  domains: ["mind"],
  keywords: ["accelerate"],
  abilities: [
    {
      // R383.3.b's own example: "recycle me" is the base cost, paid from the
      // trash he has just gone to. "Your runes" is all of them.
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "self" },
      costs: [{ kind: "recycleSelf" }],
      effect: readyRunes(99),
    },
  ],
};

export const heimerdingerInventor: CardInstance = {
  id: "heimerdinger-inventor",
  name: "Heimerdinger, Inventor",
  supertypes: ["champion"],
  tags: ["Yordle", "Heimerdinger", "Piltover"],
  text: "I have all [Exhaust] abilities of all friendly legends, units, and gear.",
  type: "unit",
  cost: cost(3, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "passive", scope: { target: "self" }, modification: { layer: "ability", op: "copyExhaustAbilities" } }],
};

export const kaiSaEvolutionary: CardInstance = {
  id: "kai-sa-evolutionary",
  name: "Kai'Sa, Evolutionary",
  supertypes: ["champion"],
  tags: ["Kai'Sa", "The Void"],
  text: "[Ganking] When I conquer, you may play a spell from your trash with Energy cost less than your points without paying its Energy cost. Then recycle it.",
  type: "unit",
  cost: cost(6, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: ["ganking"],
  abilities: [
    {
      // Fizz's grant: the spell is played through R354's real steps right
      // after, its Power still paid, and recycled as it leaves the chain.
      // "Your points" are read as this resolves, the conquer's point included.
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      effect: {
        op: "grantPlayFromTrash",
        cardType: "spell",
        belowPoints: true,
        waiveEnergy: true,
        recycleOnLeave: true,
        immediate: true,
        duration: "thisTurn",
      },
    },
  ],
};

export const malzaharFanatic: CardInstance = {
  id: "malzahar-fanatic",
  name: "Malzahar, Fanatic",
  supertypes: ["champion"],
  tags: ["Malzahar", "The Void"],
  text: "Kill a friendly unit or gear, [Exhaust]: [Action] — [Add] [A][A].",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    activated(
      [chosenCost("kill", { type: "unit", orType: "gear", controller: "friendly" }), exhaustSelf],
      // [A][A] — two Power of any domain (R163.2.b).
      addPower("any", 2),
      "action",
    ),
  ],
};

export const pitCrew: CardInstance = {
  id: "pit-crew",
  name: "Pit Crew",
  tags: ["Bandle City"],
  text: "When you play a gear, ready me.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  // A gear token an effect plays (Gold) is a gear played (R185.2.a).
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", cardType: "gear" }, effect: { op: "readySelf" } }],
};

export const riptideRex: CardInstance = {
  id: "riptide-rex",
  name: "Riptide Rex",
  tags: ["Pirate", "Bilgewater"],
  text: "When you play me, deal 6 to an enemy unit at a battlefield.",
  type: "unit",
  cost: cost(6, "mind", 2),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
      effect: dealDamage(6, 0),
    },
  ],
};

export const watchfulSentry: CardInstance = {
  id: "watchful-sentry",
  name: "Watchful Sentry",
  tags: ["Freljord"],
  text: "[Deathknell] — Draw 1.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: draw(1) }],
};

export const wraithOfEchoes: CardInstance = {
  id: "wraith-of-echoes",
  name: "Wraith of Echoes",
  tags: ["Spirit", "Shadow Isles"],
  text: "The first time a friendly unit dies each turn, draw 1.",
  type: "unit",
  cost: cost(6, "mind", 1),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R383.3.e — once each turn; a unit, not a gear. "The first time": a
    // friendly unit that died before I arrived has already been the first.
    { kind: "triggered", trigger: { on: "permanentKilled", subject: "friendly", cardType: "unit", firstThisTurn: true }, oncePerTurn: true, effect: draw(1) },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const energyConduit: CardInstance = {
  id: "energy-conduit",
  name: "Energy Conduit",
  text: "[Exhaust]: [Reaction] — [Add] [1].",
  type: "gear",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  abilities: [activated([exhaustSelf], addEnergy(1), "reaction")],
};

export const garbageGrabber: CardInstance = {
  id: "garbage-grabber",
  name: "Garbage Grabber",
  text: "Recycle 3 from your trash, [1], [Exhaust]: Draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    activated(
      [{ kind: "chosen", does: "recycle", fromTrash: true, count: 3 }, { kind: "pay", cost: cost(1) }, exhaustSelf],
      draw(1),
    ),
  ],
};

export const mushroomPouch: CardInstance = {
  id: "mushroom-pouch",
  name: "Mushroom Pouch",
  text: "At the start of your Beginning Phase, if you control a facedown card at a battlefield, draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.2.a.1 — the "if" right after the condition gates the trigger.
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      requires: { kind: "controlsFacedown" },
      effect: draw(1),
    },
  ],
};

export const orbOfRegret: CardInstance = {
  id: "orb-of-regret",
  name: "Orb of Regret",
  text: "[Exhaust]: Give a unit -1 [M] this turn, to a minimum of 1 [M].",
  type: "gear",
  cost: cost(1),
  domains: ["mind"],
  keywords: [],
  abilities: [{ ...activated([exhaustSelf], modifyMight(-1, "thisTurn", { min: 1 })), targeting: { filters: [{ type: "unit" }] } }],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const convergentMutation: CardInstance = {
  id: "convergent-mutation",
  name: "Convergent Mutation",
  text: "[Reaction] Choose a friendly unit. This turn, increase its Might to the Might of another friendly unit.",
  type: "spell",
  cost: cost(2, "mind", 1),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], { op: "raiseMightTo", targetIndex: 0, otherIndex: 1, duration: "thisTurn" }, "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "friendly", notChosen: 0 }] },
    },
  ],
};

export const fallingComet: CardInstance = {
  id: "falling-comet",
  name: "Falling Comet",
  text: "[Action] Deal 6 to a unit at a battlefield.",
  type: "spell",
  cost: cost(5),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [{ ...activated([], dealDamage(6, 0), "action"), targeting: { filters: [{ type: "unit", location: "battlefield" }] } }],
};

export const portalRescue: CardInstance = {
  id: "portal-rescue",
  name: "Portal Rescue",
  // Origins errata: "its owner plays it to their base" — `banishThenPlay`
  // already enters it under its owner, in its owner's base (R56).
  text: "[Action] Banish a friendly unit, then its owner plays it to their base, ignoring its cost.",
  type: "spell",
  cost: cost(3, "mind", 1),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], { op: "banishThenPlay", targetIndex: 0, toBase: true }, "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const progressDay: CardInstance = {
  id: "progress-day",
  name: "Progress Day",
  text: "Draw 4.",
  type: "spell",
  cost: cost(6, "mind", 1),
  domains: ["mind"],
  keywords: [],
  abilities: [activated([], draw(4))],
};

export const promisingFuture: CardInstance = {
  id: "promising-future",
  name: "Promising Future",
  // Origins errata: "banishes one of them" — `promiseChosen` banishes it.
  text: "Each player looks at the top 5 cards of their Main Deck, banishes one of them, then recycles the rest. Starting with the next player, each player plays those cards, ignoring Energy costs. (They must still pay Power costs.)",
  type: "spell",
  cost: cost(5, "mind", 1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    activated(
      [],
      seq(
        { op: "forEachPlayer", who: "each", each: { op: "promiseLook", count: 5 } },
        { op: "forEachPlayer", who: "each", startNext: true, each: { op: "promisePlay" } },
      ),
    ),
  ],
};

export const retreat: CardInstance = {
  id: "retreat",
  name: "Retreat",
  text: "[Reaction] Return a friendly unit to its owner's hand. Its owner channels 1 rune exhausted.",
  type: "spell",
  cost: cost(1),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], seq(returnToHand(0), { op: "channel", count: 1, exhausted: true, ownerOfTarget: 0 }), "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const singularity: CardInstance = {
  id: "singularity",
  name: "Singularity",
  text: "Deal 6 to each of up to two units.",
  type: "spell",
  cost: cost(6, "mind", 2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R355.13 — "up to two": each may be declined, and the second is a
      // different unit from the first.
      ...activated([], seq(dealDamage(6, 0), dealDamage(6, 1))),
      targeting: { filters: [{ type: "unit", optional: true }, { type: "unit", optional: true, notChosen: 0 }] },
    },
  ],
};

export const smokeScreen: CardInstance = {
  id: "smoke-screen",
  name: "Smoke Screen",
  text: "[Reaction] Give a unit -4 [M] this turn, to a minimum of 1 [M].",
  type: "spell",
  cost: cost(2, "mind", 1),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [{ ...activated([], modifyMight(-4, "thisTurn", { min: 1 }), "reaction"), targeting: { filters: [{ type: "unit" }] } }],
};

export const timeWarp: CardInstance = {
  id: "time-warp",
  name: "Time Warp",
  text: "Take a turn after this one. Banish this.",
  type: "spell",
  cost: cost(10, "mind", 4),
  domains: ["mind"],
  keywords: [],
  abilities: [{ ...activated([], { op: "takeExtraTurn" }), banishThis: true }],
};

export const uncheckedPower: CardInstance = {
  id: "unchecked-power",
  name: "Unchecked Power",
  text: "Exhaust all friendly units, then deal 12 to ALL units at battlefields.",
  type: "spell",
  cost: cost(7, "mind", 2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    activated(
      [],
      seq(
        { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: { op: "exhaust", targetIndex: 0 } },
        { op: "eachUnitHere", atBattlefields: true, effect: dealDamage(12, 0) },
      ),
    ),
  ],
};
