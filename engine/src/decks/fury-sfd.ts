/**
 * Fury cards from Spiritforged (SFD) that no built-in deck list uses. They live
 * in the collection (`collection.ts`); `tests/fury-sfd.test.ts` fires every
 * ability here and records it in the ledger (`tests/ledger/fury-sfd.ts`).
 */
import {
  activated,
  additionalCost,
  addPower,
  attachSelf,
  chosenCost,
  createToken,
  dealDamage,
  draw,
  entersReady,
  exhaustSelf,
  grantKeywordFor,
  ifThen,
  modifyMight,
  onSource,
  paidAdditionalCost,
  passive,
  playPermission,
  repeat,
  restrict,
  returnToHand,
  seq,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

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

export const armedAssailant: CardInstance = {
  id: "armed-assailant",
  name: "Armed Assailant",
  tags: ["Noxus"],
  text: "[Accelerate] [Weaponmaster]",
  type: "unit",
  cost: cost(6, "fury", 1),
  might: 6,
  domains: ["fury"],
  keywords: ["accelerate", "weaponmaster"],
  abilities: [],
};

export const sentinelAdept: CardInstance = {
  id: "sentinel-adept",
  name: "Sentinel Adept",
  tags: ["Shadow Isles", "Sentinel"],
  text: "[Weaponmaster]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: ["weaponmaster"],
  abilities: [],
};

export const eagerDrakehound: CardInstance = {
  id: "eager-drakehound",
  name: "Eager Drakehound",
  tags: ["Dog", "Dragon", "Noxus"],
  text: "I enter ready.",
  type: "unit",
  cost: cost(3, "fury", 1),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [entersReady()],
};

export const batteringRam: CardInstance = {
  id: "battering-ram",
  name: "Battering Ram",
  tags: ["Trifarian", "Noxus"],
  text: "I cost [1] less for each card you've played this turn, to a minimum of [1].",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [{ kind: "costModifier", reduce: { energy: 1 }, perCardPlayedThisTurn: true, minimumEnergy: 1 }],
};

export const blastCorpsCadet: CardInstance = {
  id: "blast-corps-cadet",
  name: "Blast Corps Cadet",
  tags: ["Piltover"],
  text: "You may pay [1][Fury] as an additional cost to play me. When you play me, if you paid the additional cost, deal 2 to a unit at a battlefield.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  abilities: [
    additionalCost(cost(1, "fury", 1)),
    {
      // R383.2.a.1 — the "if" right after the condition gates the trigger.
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: dealDamage(2, 0),
    },
  ],
};

export const dunebreaker: CardInstance = {
  id: "dunebreaker",
  name: "Dunebreaker",
  tags: ["The Void"],
  text: "If you have two or fewer cards in your hand, I enter ready. When I hold, draw 2.",
  type: "unit",
  cost: cost(7, "fury", 1),
  might: 7,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // Asked as it enters, by which time it has left the hand (R370.1.c).
    entersReady({ kind: "handSize", atMost: 2 }),
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: draw(2) },
  ],
};

export const gemJammer: CardInstance = {
  id: "gem-jammer",
  name: "Gem Jammer",
  tags: ["Mech", "Bandle City"],
  text: "When you play me, give a unit [Ganking] this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit" }] },
      effect: grantKeywordFor("ganking", "thisTurn"),
    },
  ],
};

export const minotaurReckoner: CardInstance = {
  id: "minotaur-reckoner",
  name: "Minotaur Reckoner",
  tags: ["Noxus"],
  text: "Units can't move to base.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [restrict({ what: "move", to: "base" }, { target: "allUnits" })],
};

export const perchedGrimwyrm: CardInstance = {
  id: "perched-grimwyrm",
  name: "Perched Grimwyrm",
  tags: ["Dragon", "Shadow Isles"],
  text: "Play me only to a battlefield you conquered this turn. (You can't play me anywhere else.)",
  type: "unit",
  cost: cost(4),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [playPermission({ kind: "onlyConqueredThisTurn" })],
};

export const voidDrone: CardInstance = {
  id: "void-drone",
  name: "Void Drone",
  tags: ["The Void"],
  text: "I cost [2] less to play from anywhere other than your hand.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [{ kind: "costModifier", reduce: { energy: 2 }, when: { kind: "sourceNotInHand" } }],
};

export const voidHatchling: CardInstance = {
  id: "void-hatchling",
  name: "Void Hatchling",
  tags: ["The Void"],
  text: "If you would reveal cards from a deck, look at the top card first. You may recycle it. Then reveal those cards.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  // A replacement on its controller's reveals, read by `execute` (abilities.ts).
  abilities: [passive({ target: "self" }, { layer: "ability", op: "peekDeckReveals" })],
};

// ---------------------------------------------------------------------------
// Champions.
// ---------------------------------------------------------------------------

export const lucianGunslinger: CardInstance = {
  id: "lucian-gunslinger",
  name: "Lucian, Gunslinger",
  supertypes: ["champion"],
  tags: ["Lucian", "Demacia", "Sentinel"],
  text: "[Assault] When I attack, deal damage equal to my [Assault] to an enemy unit here.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: { op: "dealDamage", amount: 0, targetIndex: 0, assaultOfSource: true },
    },
  ],
};

export const rekSaiBreacher: CardInstance = {
  id: "rek-sai-breacher",
  name: "Rek'Sai, Breacher",
  supertypes: ["champion"],
  tags: ["Rek'Sai", "The Void"],
  text: "[Accelerate] [Assault] Friendly units played from anywhere other than a player's hand have [Accelerate].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: ["accelerate", "assault"],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "offHandKeyword", keyword: "accelerate", cardType: "unit" })],
};

export const rellMagnetic: CardInstance = {
  id: "rell-magnetic",
  name: "Rell, Magnetic",
  supertypes: ["champion"],
  tags: ["Rell", "Noxus"],
  // Spiritforged errata (2026-01-14): "If you do, then do this: Attach it to
  // me." `takeEquipmentToSource` attaches only a gear that was played; the
  // "do this" is resolved inline (mechanic-survey.md).
  text: "[Tank] When I attack, you may play an Equipment with Energy cost no more than [2], ignoring its cost. If you do, then do this: Attach it to me.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: ["tank"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      effect: { op: "playEquipmentToSource", maxEnergy: 2 },
    },
  ],
};

export const rengarPouncing: CardInstance = {
  id: "rengar-pouncing",
  name: "Rengar, Pouncing",
  supertypes: ["champion"],
  tags: ["Cat", "Rengar", "Ixtal"],
  text: "[Reaction] [Assault 2] I can be played to a battlefield you're attacking.",
  type: "unit",
  cost: cost(3, "fury", 1),
  might: 3,
  assault: 2,
  domains: ["fury"],
  keywords: ["reaction", "assault"],
  abilities: [playPermission({ kind: "attackingBattlefield" })],
};

export const rumbleHotheaded: CardInstance = {
  id: "rumble-hotheaded",
  name: "Rumble, Hotheaded",
  supertypes: ["champion"],
  tags: ["Mech", "Yordle", "Rumble", "Bandle City"],
  text: "Your Mechs each have [Assault]. When I conquer, you may recycle another friendly unit to play a Mech from your trash. Reduce its Energy cost by the Might of the unit you recycled.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "ability", op: "grantKeyword", keyword: "assault" }),
    {
      // The unit to recycle is named as the trigger finalizes; the recycle is
      // done as it resolves (mechanic-survey.md).
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: { op: "recycleToPlayTagged", targetIndex: 0, tag: "Mech" },
    },
  ],
};

export const vayneHunter: CardInstance = {
  id: "vayne-hunter",
  name: "Vayne, Hunter",
  supertypes: ["champion"],
  tags: ["Vayne", "Demacia", "Sentinel"],
  text: "[Assault 3] If an opponent controls a battlefield, I enter ready. When I conquer, you may pay [1] to return me to my owner's hand.",
  type: "unit",
  cost: cost(4, "fury", 1),
  might: 2,
  assault: 3,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [
    entersReady({ kind: "opponentControlsBattlefield" }),
    {
      // R383.3.b — the cost after "you may" is the trigger's base cost.
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }],
      effect: onSource(returnToHand(0)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const againstTheOdds: CardInstance = {
  id: "against-the-odds",
  name: "Against the Odds",
  text: "[Reaction] Give a friendly unit at a battlefield +2 [M] this turn for each enemy unit there.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly", location: "battlefield" }] },
      effect: { op: "modifyMight", amount: 2, duration: "thisTurn", targetIndex: 0, perEnemyThere: true },
    },
  ],
};

export const angleShot: CardInstance = {
  id: "angle-shot",
  name: "Angle Shot",
  text: "[Reaction] Choose a unit and an Equipment with the same controller. Attach that Equipment to that unit or detach that Equipment from that unit. Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      effect: seq({ op: "attachGear", gearIndex: 1, unitIndex: 0 }, draw(1)),
      modes: [
        {
          effect: seq({ op: "attachGear", gearIndex: 1, unitIndex: 0 }, draw(1)),
          targeting: { filters: [{ type: "unit" }, { type: "gear", tag: "Equipment", sameControllerAs: 0 }] },
        },
        {
          effect: seq({ op: "detach", targetIndex: 1 }, draw(1)),
          targeting: { filters: [{ type: "unit" }, { type: "gear", tag: "Equipment", sameControllerAs: 0, attachedToChosen: 0 }] },
        },
      ],
    },
  ],
};

export const bloodRush: CardInstance = {
  id: "blood-rush",
  name: "Blood Rush",
  text: "[Action] [Repeat] [1] Give a unit [Assault 2] this turn.",
  type: "spell",
  cost: cost(1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    repeat({ energy: 1 }),
    {
      // Spiritforged errata (2026-01-14): "this turn" was accidentally left
      // off the printed card, so R801.3.a.2's named duration applies rather
      // than R801.3.a.3's "as long as it stays on the board".
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: grantKeywordFor("assault", "thisTurn", 2),
    },
  ],
};

export const bushwhack: CardInstance = {
  id: "bushwhack",
  name: "Bushwhack",
  text: "[Hidden] Friendly units enter ready this turn. Play a Gold gear token exhausted.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: ["hidden"],
  // Tokens enter exhausted by default (R185.2.d), the Gold included.
  abilities: [activated([], seq({ op: "unitsEnterReadyThisTurn" }, createToken("gold")))],
};

export const detonate: CardInstance = {
  id: "detonate",
  name: "Detonate",
  text: "Kill a gear. Its controller draws 2.",
  type: "spell",
  cost: cost(1, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      ...activated([], { op: "kill", targetIndex: 0, controllerDraws: 2 }),
      targeting: { filters: [{ type: "gear" }] },
    },
  ],
};

export const piercingLight: CardInstance = {
  id: "piercing-light",
  name: "Piercing Light",
  text: "[Repeat] [2][Fury] Deal 2 to a unit at a battlefield, then deal 2 to up to one other unit.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    repeat(cost(2, "fury", 1)),
    {
      // R355.5.a — one execution cannot name the same unit twice.
      ...activated([], seq(dealDamage(2, 0), dealDamage(2, 1))),
      targeting: { filters: [{ type: "unit", location: "battlefield" }, { type: "unit", optional: true }] },
    },
  ],
};

export const suddenStorm: CardInstance = {
  id: "sudden-storm",
  name: "Sudden Storm",
  text: "[Hidden] [Action] Deal 2 to a unit at a battlefield. If it's attacking, deal 4 to it instead.",
  type: "spell",
  cost: cost(3),
  domains: ["fury"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: ifThen({ kind: "targetAttacking" }, dealDamage(4, 0), dealDamage(2, 0)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const assemblyRig: CardInstance = {
  id: "assembly-rig",
  name: "Assembly Rig",
  text: "[1][Fury], Recycle a unit from your trash, Exhaust: Play a 3 [M] Mech unit token to your base.",
  type: "gear",
  cost: cost(4),
  domains: ["fury"],
  keywords: [],
  abilities: [
    activated(
      [
        { kind: "pay", cost: cost(1, "fury", 1) },
        { kind: "chosen", does: "recycle", fromTrash: true, trashType: "unit", count: 1 },
        exhaustSelf,
      ],
      createToken("mech", 1, { to: "base" }),
    ),
  ],
};

export const sealOfRage: CardInstance = {
  id: "seal-of-rage",
  name: "Seal of Rage",
  text: "Exhaust: [Reaction] [Add] [Fury].",
  type: "gear",
  cost: cost(0, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [activated([exhaustSelf], addPower("fury", 1), "reaction")],
};

export const recurveBow: CardInstance = {
  id: "recurve-bow",
  name: "Recurve Bow",
  tags: ["Equipment"],
  text: "[Equip] [Fury] When I attack or defend, deal 2 to an enemy unit here.",
  type: "gear",
  cost: cost(2),
  domains: ["fury"],
  keywords: [],
  attachment: {
    abilities: [
      {
        // R434.1.c — "I" is the unit it is attached to.
        kind: "triggered",
        trigger: { on: "designated", subject: "self" },
        targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
        effect: dealDamage(2, 0),
      },
    ],
  },
  abilities: [equip(cost(0, "fury", 1))],
};

export const serratedDirk: CardInstance = {
  id: "serrated-dirk",
  name: "Serrated Dirk",
  tags: ["Equipment"],
  text: "[Equip] [Fury] [Assault 2]",
  type: "gear",
  cost: cost(1),
  domains: ["fury"],
  keywords: [],
  attachment: {
    abilities: [passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "assault", value: 2 })],
  },
  abilities: [equip(cost(0, "fury", 1))],
};

export const skyfallOfAreion: CardInstance = {
  id: "skyfall-of-areion",
  name: "Skyfall of Areion",
  tags: ["Equipment"],
  text: "[Equip] [1][Fury] (+2 [M]) My hold effects are also conquer effects, and vice versa.",
  type: "gear",
  cost: cost(3),
  domains: ["fury"],
  keywords: [],
  attachment: { mightBonus: 2, holdIsConquer: true },
  abilities: [equip(cost(1, "fury", 1))],
};
