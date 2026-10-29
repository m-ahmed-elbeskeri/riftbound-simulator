/**
 * Collection cards: fury-ogn. Fury cards from Origins (OGN, and its starter
 * decks OGS) that no built-in deck list uses. See runs/card-todo/fury-ogn.json
 * for the card list; `tests/fury-ogn.test.ts` fires every ability here and
 * records it in its ledger (`tests/ledger/fury-ogn.ts`).
 */
import {
  activated,
  additionalCost,
  anthemKeyword,
  dealDamage,
  discard,
  discardCost,
  draw,
  exhaust,
  exhaustSelf,
  forEachPlayer,
  grantKeywordFor,
  heal,
  kill,
  modifyMight,
  onSource,
  passive,
  ready,
  recall,
  restrictionAura,
  restrictPlayer,
  scorePoint,
  seq,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** "…a unit at a battlefield", the target most Fury burn names. */
const UNIT_AT_BATTLEFIELD = { filters: [{ type: "unit" as const, location: "battlefield" as const }] };

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

export const blazingScorcher: CardInstance = {
  id: "blazing-scorcher",
  name: "Blazing Scorcher",
  tags: ["Dragon", "Noxus"],
  text: "[Accelerate]",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["fury"],
  keywords: ["accelerate"],
  abilities: [],
};

export const legionRearguard: CardInstance = {
  id: "legion-rearguard",
  name: "Legion Rearguard",
  tags: ["Trifarian", "Noxus"],
  text: "[Accelerate]",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: ["accelerate"],
  abilities: [],
};

export const poutyPoro: CardInstance = {
  id: "pouty-poro",
  name: "Pouty Poro",
  tags: ["Poro"],
  text: "[Deflect]",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: ["deflect"],
  abilities: [],
};

// ---------------------------------------------------------------------------
// Board abilities.
// ---------------------------------------------------------------------------

export const captainFarron: CardInstance = {
  id: "captain-farron",
  name: "Captain Farron",
  tags: ["Trifarian", "Noxus"],
  text: "Other friendly units here have [Assault].",
  type: "unit",
  cost: cost(4, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [anthemKeyword("assault")],
};

export const magmaWurm: CardInstance = {
  id: "magma-wurm",
  name: "Magma Wurm",
  tags: ["Freljord"],
  text: "Other friendly units enter ready.",
  type: "unit",
  cost: cost(8, "fury", 1),
  might: 8,
  domains: ["fury"],
  keywords: [],
  // R369.3 — read off the board as each friendly unit enters, the way Wuju
  // Master's is; the Wurm is not on the board as it enters itself ("other").
  abilities: [{ kind: "entryReplacement", ready: true, forFriendlyUnits: true }],
};

export const noxusSaboteur: CardInstance = {
  id: "noxus-saboteur",
  name: "Noxus Saboteur",
  tags: ["Trifarian", "Noxus"],
  text: "Your opponents' [Hidden] cards can't be revealed here.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  // R421.4 is the only reveal of a facedown card, so this forbids that.
  abilities: [restrictionAura("beRevealed", "enemy", { here: true })],
};

export const ragingSoul: CardInstance = {
  id: "raging-soul",
  name: "Raging Soul",
  tags: ["Spirit", "Shadow Isles"],
  text: "If you've discarded a card this turn, I have [Assault] and [Ganking].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "assault" }, { when: "discardedThisTurn" }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "discardedThisTurn" }),
  ],
};

export const brazenBuccaneer: CardInstance = {
  id: "brazen-buccaneer",
  name: "Brazen Buccaneer",
  tags: ["Pirate", "Bilgewater"],
  text: "As you play me, you may discard 1 as an additional cost. If you do, reduce my cost by [2].",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R356.2.b — the optional discard; R356.4 — the reduction it buys.
    additionalCost(discardCost(1)),
    { kind: "costModifier", reduce: { energy: 2 }, ifPaidOptional: true },
  ],
};

// ---------------------------------------------------------------------------
// Play effects.
// ---------------------------------------------------------------------------

export const brynhirThundersong: CardInstance = {
  id: "brynhir-thundersong",
  name: "Brynhir Thundersong",
  tags: ["Freljord"],
  text: "When you play me, opponents can't play cards this turn.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: forEachPlayer(restrictPlayer({ what: "play" }), "eachOpponent"),
    },
  ],
};

export const chemtechEnforcer: CardInstance = {
  id: "chemtech-enforcer",
  name: "Chemtech Enforcer",
  tags: ["Zaun"],
  text: "[Assault 2] When you play me, discard 1.",
  type: "unit",
  cost: cost(2),
  might: 2,
  assault: 2,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: discard(1) }],
};

export const dangerousDuo: CardInstance = {
  id: "dangerous-duo",
  name: "Dangerous Duo",
  tags: ["Mech", "Bandle City"],
  text: "[Legion] When you play me, give a unit +2 [M] this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R812.2 — [Legion] gates the play effect on another card played this turn.
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "legion" },
      targeting: { filters: [{ type: "unit" }] },
      effect: modifyMight(2, "thisTurn"),
    },
  ],
};

export const scrapyardChampion: CardInstance = {
  id: "scrapyard-champion",
  name: "Scrapyard Champion",
  tags: ["Mech", "Bandle City"],
  text: "[Legion] When you play me, discard 2, then draw 2.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "legion" },
      effect: seq(discard(2), draw(2)),
    },
  ],
};

export const kadregrinTheInfernal: CardInstance = {
  id: "kadregrin-the-infernal",
  name: "Kadregrin the Infernal",
  tags: ["Dragon", "Demacia"],
  text: "When you play me, draw 1 for each of your [Mighty] units.",
  type: "unit",
  cost: cost(9, "fury", 2),
  might: 9,
  domains: ["fury"],
  keywords: [],
  // R708 — counted as it resolves, Kadregrin among them.
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "draw", count: 1, perFriendlyMighty: true } }],
};

export const ragingFirebrand: CardInstance = {
  id: "raging-firebrand",
  name: "Raging Firebrand",
  tags: ["Dragon", "Mount Targon"],
  text: "When you play me, the next spell you play this turn costs [5] less.",
  type: "unit",
  cost: cost(6, "fury", 1),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R356.4 — waits for the next spell; cleared as the turn ends.
      effect: { op: "discountNextCard", reduce: cost(5), cardType: "spell" },
    },
  ],
};

export const dariusTrifarian: CardInstance = {
  id: "darius-trifarian",
  name: "Darius, Trifarian",
  supertypes: ["champion"],
  tags: ["Trifarian", "Darius", "Noxus"],
  text: "When you play your second card in a turn, give me +2 [M] this turn and ready me.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R812.1.c's list of finalized cards, exactly two with the one just played.
      kind: "triggered",
      trigger: { on: "cardPlayed", subject: "friendly" },
      requires: { kind: "cardsPlayedThisTurn", count: 2 },
      effect: onSource(seq(modifyMight(2, "thisTurn"), ready(0))),
    },
  ],
};

// ---------------------------------------------------------------------------
// The trash.
// ---------------------------------------------------------------------------

export const flameChompers: CardInstance = {
  id: "flame-chompers",
  name: "Flame Chompers",
  tags: ["Zaun"],
  text: "When you discard me, you may pay [Fury] to play me.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — the [Fury] is the trigger's base cost, and buys the play.
      kind: "triggered",
      trigger: { on: "cardDiscarded", subject: "self" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "fury", 1) }],
      effect: { op: "playSourceFromTrash" },
    },
  ],
};

export const immortalPhoenix: CardInstance = {
  id: "immortal-phoenix",
  name: "Immortal Phoenix",
  tags: ["Spirit"],
  text: "[Assault 2] When you kill a unit with a spell, you may pay [1][Fury] to play me from your trash.",
  type: "unit",
  cost: cost(3, "fury", 1),
  might: 3,
  assault: 2,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "any", bySpell: true, cardType: "unit" },
      fromTrash: true,
      optional: true,
      costs: [{ kind: "pay", cost: cost(1, "fury", 1) }],
      effect: { op: "playSourceFromTrash" },
    },
  ],
};

// ---------------------------------------------------------------------------
// Combat.
// ---------------------------------------------------------------------------

export const tryndamereBarbarian: CardInstance = {
  id: "tryndamere-barbarian",
  name: "Tryndamere, Barbarian",
  supertypes: ["champion"],
  tags: ["Tryndamere", "Freljord"],
  text: "When I conquer after an attack, if you assigned 5 or more excess damage to enemy units, you score 1 point.",
  type: "unit",
  cost: cost(7, "fury", 2),
  might: 8,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R383.2.a.1 — the "if" is part of the condition (Sivir, Ambitious's).
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      requires: { kind: "excessDamageAtEvent", atLeast: 5 },
      effect: scorePoint(1),
    },
  ],
};

export const volibearFurious: CardInstance = {
  id: "volibear-furious",
  name: "Volibear, Furious",
  supertypes: ["champion"],
  tags: ["Volibear", "Freljord"],
  text: "[Deflect 2] When I attack, deal 5 damage split among any number of enemy units here.",
  type: "unit",
  cost: cost(10, "fury", 2),
  might: 9,
  deflect: 2,
  domains: ["fury"],
  keywords: ["deflect"],
  abilities: [
    {
      // R355.14.e — the split is placed on resolution, a point at a time.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      effect: { op: "splitDamage", targetIndex: 0, amount: 5, among: { type: "unit", controller: "enemy", atSource: true } },
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const blindFury: CardInstance = {
  id: "blind-fury",
  name: "Blind Fury",
  text: "[Action] Each opponent reveals the top card of their Main Deck. Choose one and banish it, then play it, ignoring its cost. Then recycle the rest.",
  type: "spell",
  cost: cost(4, "fury", 2),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [activated([], { op: "revealOpponentsTopToPlay" }, "action")],
};

export const cleave: CardInstance = {
  id: "cleave",
  name: "Cleave",
  text: "[Action] Give a unit [Assault 3] this turn.",
  type: "spell",
  cost: cost(1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [{ ...activated([], grantKeywordFor("assault", "thisTurn", 3), "action"), targeting: { filters: [{ type: "unit" }] } }],
};

export const disintegrate: CardInstance = {
  id: "disintegrate",
  name: "Disintegrate",
  text: "[Action] Deal 3 to a unit at a battlefield. If this kills it, do this: draw 1.",
  type: "spell",
  cost: cost(4),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      // "If this kills it": killed as part of the resolution so the kill can
      // be counted (R142.4.b), as Alpha Strike's are.
      ...activated([], seq(dealDamage(3), { op: "killLethallyDamaged", perKill: draw(1) }), "action"),
      targeting: UNIT_AT_BATTLEFIELD,
    },
  ],
};

export const firestorm: CardInstance = {
  id: "firestorm",
  name: "Firestorm",
  text: "Deal 3 to all enemy units at a battlefield.",
  type: "spell",
  cost: cost(6, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      ...activated([], { op: "eachUnitHere", atTargetIndex: 0, controller: "enemy", effect: dealDamage(3) }),
      targeting: { filters: [{ type: "battlefield" }] },
    },
  ],
};

export const getExcited: CardInstance = {
  id: "get-excited",
  name: "Get Excited!",
  text: "[Action] Discard 1. Deal its Energy cost as damage to a unit at a battlefield.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [{ ...activated([], { op: "discardThenDealCost", targetIndex: 0 }, "action"), targeting: UNIT_AT_BATTLEFIELD }],
};

export const hextechRay: CardInstance = {
  id: "hextech-ray",
  name: "Hextech Ray",
  text: "[Action] Deal 3 to a unit at a battlefield.",
  type: "spell",
  cost: cost(1, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [{ ...activated([], dealDamage(3), "action"), targeting: UNIT_AT_BATTLEFIELD }],
};

export const incinerate: CardInstance = {
  id: "incinerate",
  name: "Incinerate",
  text: "[Action] Deal 2 to a unit at a battlefield.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [{ ...activated([], dealDamage(2), "action"), targeting: UNIT_AT_BATTLEFIELD }],
};

export const voidSeeker: CardInstance = {
  id: "void-seeker",
  name: "Void Seeker",
  text: "[Action] Deal 4 to a unit at a battlefield. Draw 1.",
  type: "spell",
  cost: cost(3, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [{ ...activated([], seq(dealDamage(4), draw(1)), "action"), targeting: UNIT_AT_BATTLEFIELD }],
};

export const skySplitter: CardInstance = {
  id: "sky-splitter",
  name: "Sky Splitter",
  text: "[Action] This spell's Energy cost is reduced by the highest Might among units you control. Deal 5 to a unit at a battlefield.",
  type: "spell",
  cost: cost(8, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    // R356.4 — [1] less per point of that Might, never below zero (R356.6).
    { kind: "costModifier", reduce: { energy: 1 }, perHighestMight: true },
    { ...activated([], dealDamage(5), "action"), targeting: UNIT_AT_BATTLEFIELD },
  ],
};

export const shakedown: CardInstance = {
  id: "shakedown",
  name: "Shakedown",
  text: "[Reaction] Choose an enemy unit. Deal 6 to it unless its controller has you draw 2.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], { op: "damageUnlessDraw", targetIndex: 0, amount: 6, draw: 2 }, "reaction"),
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
    },
  ],
};

export const thermoBeam: CardInstance = {
  id: "thermo-beam",
  name: "Thermo Beam",
  text: "[Action] Kill all gear.",
  type: "spell",
  cost: cost(5, "fury", 2),
  domains: ["fury"],
  keywords: ["action"],
  // R355.5.a — "all" chooses nothing, so nothing here is a target.
  abilities: [activated([], { op: "eachUnitHere", anywhere: true, gearOnly: true, effect: kill(0) }, "action")],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const ironBallista: CardInstance = {
  id: "iron-ballista",
  name: "Iron Ballista",
  text: "This enters exhausted. Exhaust: Deal 2 to a unit at a battlefield.",
  type: "gear",
  cost: cost(3),
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R359.2.d's gear enters ready otherwise (Honeyfruit's replacement).
    { kind: "entryReplacement", exhausted: true },
    { ...activated([exhaustSelf], dealDamage(2)), targeting: UNIT_AT_BATTLEFIELD },
  ],
};

export const ravenbornTome: CardInstance = {
  id: "ravenborn-tome",
  name: "Ravenborn Tome",
  text: "Exhaust: The next spell you play this turn deals 1 Bonus Damage.",
  type: "gear",
  cost: cost(3),
  domains: ["fury"],
  keywords: [],
  // R712 — each instance of damage that spell deals is increased by 1.
  abilities: [activated([exhaustSelf], { op: "nextSpellBonusDamage", amount: 1 })],
};

export const sunDisc: CardInstance = {
  id: "sun-disc",
  name: "Sun Disc",
  text: "Exhaust: [Legion] The next unit you play this turn enters ready.",
  type: "gear",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R812.2 — [Legion] gates the ability on another card played this turn.
    { ...activated([exhaustSelf], { op: "nextUnitPlayedBonus", readyOnly: true }), when: { kind: "legion" } },
  ],
};

export const unlicensedArmory: CardInstance = {
  id: "unlicensed-armory",
  name: "Unlicensed Armory",
  text: "Discard 1, Exhaust: Choose a friendly unit. The next time it would die this turn, you may pay [Fury] to heal it, exhaust it, and recall it instead.",
  type: "gear",
  cost: cost(2),
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      ...activated([discardCost(1), exhaustSelf], {
        // R369 — a death replacement granted for the turn (Highlander's), with
        // a price. Origins errata (2025-10-28) added the heal: a recall alone
        // leaves the damage where it is (R460, 2026-10-09), so a unit saved
        // from lethal damage came home still lethally damaged.
        op: "grantDeathShield",
        targetIndex: 0,
        instead: seq(heal(0), exhaust(0), recall(0)),
        cost: cost(0, "fury", 1),
      }),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};
