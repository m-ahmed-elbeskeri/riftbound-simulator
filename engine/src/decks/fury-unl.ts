/**
 * Fury cards from Unleashed (UNL) that no built-in deck list uses. Registered
 * in `collection.ts`; `tests/fury-unl.test.ts` fires every ability here and
 * records it in the ledger (`tests/ledger/fury-unl.ts`).
 */
import {
  activated,
  atBattlefield,
  attachSelf,
  buff,
  createToken,
  dealDamage,
  discardCost,
  doubleMight,
  draw,
  drawPerBattlefield,
  entersReady,
  grantKeywordFor,
  ifThen,
  modifyMight,
  onSource,
  passive,
  ready,
  repeat,
  scaleDamage,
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
const FURY = cost(0, "fury", 1);
const played = { on: "unitPlayed", subject: "self" } as const;
/** R471.2.a â€” "When I conquer": the battlefield I stand at, scored by conquest. */
const conquer = { on: "battlefieldScored", subject: "here", method: "conquer" } as const;
const readyMe = { op: "readySelf" } as const;

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const arenaKingpin: CardInstance = {
  id: "arena-kingpin",
  name: "Arena Kingpin",
  tags: ["Yordle", "Noxus"],
  text: "I enter ready. [Exhaust]: Give a unit +3 [M] this turn.",
  type: "unit",
  cost: cost(5),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    entersReady(),
    { ...activated([{ kind: "exhaustSelf" }], modifyMight(3, "thisTurn")), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const inviolusVox: CardInstance = {
  id: "inviolus-vox",
  name: "Inviolus Vox",
  tags: ["Dragon", "Mount Targon"],
  text: "When I conquer, give a friendly unit +8 [M] this turn.",
  type: "unit",
  cost: cost(8, "fury", 2),
  might: 8,
  domains: ["fury"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: conquer, targeting: { filters: [{ type: "unit", controller: "friendly" }] }, effect: modifyMight(8, "thisTurn") },
  ],
};

export const katarinaReckless: CardInstance = {
  id: "katarina-reckless",
  name: "Katarina, Reckless",
  supertypes: ["champion"],
  tags: ["Katarina", "Noxus"],
  text: "When you hide a card, ready me. When you play a card from face down, deal 2 to an enemy unit.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R421 â€” Hide is its own action, off the chain (R811.1.c.2).
    { kind: "triggered", trigger: { on: "cardHidden", subject: "friendly" }, effect: readyMe },
    // R811.1.b â€” a play out of a Facedown Zone, unit or spell.
    {
      kind: "triggered",
      trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true },
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: dealDamage(2),
    },
  ],
};

export const lordBroadmane: CardInstance = {
  id: "lord-broadmane",
  name: "Lord Broadmane",
  tags: ["Noxus"],
  text: "[Ambush] When you play me, give your other units here [Assault] this turn.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: ["ambush"],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      effect: { op: "eachUnitHere", controller: "friendly", excludeSource: true, effect: grantKeywordFor("assault", "thisTurn") },
    },
  ],
};

export const mischievousMarai: CardInstance = {
  id: "mischievous-marai",
  name: "Mischievous Marai",
  tags: ["Bilgewater"],
  text: "[Hidden] When you play me to a battlefield, deal 2 to an enemy unit here.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      // R383.2.a.1 â€” "to a battlefield" is part of the trigger condition.
      requires: { kind: "enteringAtBattlefield" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: dealDamage(2),
    },
  ],
};

export const preparedNeophyte: CardInstance = {
  id: "prepared-neophyte",
  name: "Prepared Neophyte",
  tags: ["Shadow Isles"],
  text: "If you've spent [4] or more to play a spell this turn, I have +4 [M].",
  type: "unit",
  cost: cost(3),
  might: 1,
  domains: ["fury"],
  keywords: [],
  abilities: [
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 4 }, { when: "spellEnergySpentAtLeast", amount: 4 }),
  ],
};

export const redBrambleback: CardInstance = {
  id: "red-brambleback",
  name: "Red Brambleback",
  tags: ["Ionia"],
  text: "[Accelerate] Your conquer effects for conquering here trigger an additional time. When I conquer, [Buff] a friendly unit.",
  type: "unit",
  cost: cost(4, "fury", 1),
  might: 4,
  domains: ["fury"],
  keywords: ["accelerate"],
  abilities: [
    // R383.3 â€” read by `harvestTriggers`; it echoes its own conquer trigger too.
    { kind: "triggerEcho", on: "conquerHere" },
    { kind: "triggered", trigger: conquer, targeting: { filters: [{ type: "unit", controller: "friendly" }] }, effect: buff(0) },
  ],
};

export const rengarUnseen: CardInstance = {
  id: "rengar-unseen",
  name: "Rengar, Unseen",
  supertypes: ["champion"],
  tags: ["Cat", "Rengar", "Ixtal"],
  text: "[Accelerate] [Assault 2] [Deflect] [Ganking]",
  type: "unit",
  cost: cost(4, "fury", 1),
  might: 4,
  assault: 2,
  domains: ["fury"],
  keywords: ["accelerate", "assault", "deflect", "ganking"],
  abilities: [],
};

export const revnaTheLorekeeper: CardInstance = {
  id: "revna-the-lorekeeper",
  name: "Revna the Lorekeeper",
  tags: ["Freljord"],
  text: "[Ganking] When you play a spell, if you spent [4] or more, ready me.",
  type: "unit",
  cost: cost(7, "fury", 1),
  might: 7,
  domains: ["fury"],
  keywords: ["ganking"],
  abilities: [
    // R383.2.a.1 â€” "if you spent [4] or more" sits right after the condition,
    // so it gates the trigger: the Energy actually paid for that spell.
    { kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly", minEnergySpent: 4 }, effect: readyMe },
  ],
};

export const scorchclaw: CardInstance = {
  id: "scorchclaw",
  name: "Scorchclaw",
  tags: ["Dog", "Noxus"],
  text: "[Hunt 2] [Level 3][>] I have +1 [M] and enter ready.",
  type: "unit",
  cost: cost(3, "fury", 1),
  might: 3,
  hunt: 2,
  domains: ["fury"],
  keywords: ["hunt"],
  abilities: [
    // R824.1.b.1 â€” "while you have 3 or more XP", for each half.
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 3 }),
    entersReady({ kind: "hasXP", atLeast: 3 }),
  ],
};

export const sharkling: CardInstance = {
  id: "sharkling",
  name: "Sharkling",
  tags: ["Bilgewater"],
  text: "[Accelerate] [Assault 4]",
  type: "unit",
  cost: cost(3),
  might: 1,
  assault: 4,
  domains: ["fury"],
  keywords: ["accelerate", "assault"],
  abilities: [],
};

export const toweringPairofant: CardInstance = {
  id: "towering-pairofant",
  name: "Towering Pairofant",
  tags: ["Shurima"],
  text: "[Assault] If a unit died this turn, I enter ready.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [entersReady({ kind: "unitDiedThisTurn" })],
};

export const undyingLegion: CardInstance = {
  id: "undying-legion",
  name: "Undying Legion",
  tags: ["Spirit", "Shadow Isles"],
  text: "[Legion][>] You may play me from your trash for [3][Fury].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  // R812.1.c â€” Legion: another card finalized by you this turn.
  abilities: [{ kind: "trashPlay", cost: cost(3, "fury", 1), when: { kind: "legion" } }],
};

export const viHotheaded: CardInstance = {
  id: "vi-hotheaded",
  name: "Vi, Hotheaded",
  supertypes: ["champion"],
  tags: ["Vi", "Zaun"],
  text: "[Deflect] [2][Fury]: Double my Might this turn.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["fury"],
  keywords: ["deflect"],
  // R432.1.a â€” the doubling is a fixed amount once applied.
  abilities: [activated([{ kind: "pay", cost: cost(2, "fury", 1) }], onSource(doubleMight("thisTurn")))],
};

export const xerathFreed: CardInstance = {
  id: "xerath-freed",
  name: "Xerath, Freed",
  supertypes: ["champion"],
  tags: ["Shurima", "Xerath"],
  text: "[Fury], [Exhaust]: Deal 3 to a unit. Use this ability only while I'm at a battlefield.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      ...activated([{ kind: "pay", cost: FURY }, { kind: "exhaustSelf" }], dealDamage(3)),
      targeting: { filters: [{ type: "unit" }] },
      when: atBattlefield,
    },
  ],
};

export const yetiBrawler: CardInstance = {
  id: "yeti-brawler",
  name: "Yeti Brawler",
  tags: ["Noxus"],
  text: "When I conquer, if you assigned 3 or more excess damage, play two Gold gear tokens exhausted.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R142.4.b's excess, assigned in the combat just won there.
    { kind: "triggered", trigger: conquer, requires: { kind: "excessDamageAtEvent", atLeast: 3 }, effect: createToken("gold", 2) },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

/** R818.1.b â€” "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

export const blightedBattleaxe: CardInstance = {
  id: "blighted-battleaxe",
  name: "Blighted Battleaxe",
  tags: ["Equipment"],
  text: "[Equip] [1][Fury] (+4 [M]) At the end of your turn, if I didn't conquer this turn, unattach this and deal 4 to me.",
  type: "gear",
  cost: cost(4),
  domains: ["fury"],
  keywords: [],
  attachment: {
    mightBonus: 4,
    // R718.3 â€” appended to the unit's text, so "I" and "me" are the unit.
    abilities: [
      {
        kind: "triggered",
        trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
        requires: { kind: "not", of: { kind: "sourceConqueredThisTurn" } },
        effect: seq({ op: "detachNamedFromSource", name: "Blighted Battleaxe" }, onSource(dealDamage(4))),
      },
    ],
  },
  abilities: [equip(cost(1, "fury", 1))],
};

export const freshBeans: CardInstance = {
  id: "fresh-beans",
  name: "Fresh Beans",
  text: "When you play a unit during a showdown, you may exhaust this to draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit" },
      requires: { kind: "inShowdown" },
      optional: true,
      // R383.3.b â€” the cost after the "you may" is the trigger's base cost.
      costs: [{ kind: "exhaustSelf" }],
      effect: draw(1),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const dancingGrenade: CardInstance = {
  id: "dancing-grenade",
  name: "Dancing Grenade",
  text: "Deal 2 to a unit. Its controller may play this spell again for [A]. If they do, this deals 1 additional Bonus Damage for each time this spell has dealt damage this turn.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    // The replay is made as this resolves (R419.3; mechanic-survey.md).
    { ...activated([], { op: "dancingGrenade", amount: 2, targetIndex: 0 }), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const lotusTrap: CardInstance = {
  id: "lotus-trap",
  name: "Lotus Trap",
  text: "[Hidden] [Reaction] Choose a unit. Double all damage that would be dealt to it this turn.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: ["hidden", "reaction"],
  abilities: [
    // R369.2 â€” a damage replacement with a lifetime.
    { ...activated([], scaleDamage(2, "thisTurn"), "reaction"), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const monsterHarpoon: CardInstance = {
  id: "monster-harpoon",
  name: "Monster Harpoon",
  text: "[Action] Deal 2 to a unit at a battlefield. If you control a facedown card, deal 4 to it instead.",
  type: "spell",
  cost: cost(1, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], ifThen({ kind: "controlsFacedown" }, dealDamage(4), dealDamage(2)), "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

export const rightOfConquest: CardInstance = {
  id: "right-of-conquest",
  name: "Right of Conquest",
  text: "Draw 1, then draw 1 for each battlefield you or allies control.",
  type: "spell",
  cost: cost(3, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [activated([], seq(draw(1), drawPerBattlefield()))],
};

export const smite: CardInstance = {
  id: "smite",
  name: "Smite",
  text: "[Action] Deal 3 to a unit at a battlefield. If it would die this turn, banish it instead.",
  type: "spell",
  cost: cost(2, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      // R369 â€” the replacement is set first, so the 3 it is dealt can already
      // send it to banishment rather than the trash (R427).
      ...activated([], seq({ op: "grantDeathShield", targetIndex: 0, instead: { op: "banish", targetIndex: 0 } }, dealDamage(3)), "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

export const squareUp: CardInstance = {
  id: "square-up",
  name: "Square Up",
  text: "[Repeat] - Discard 1. Give a unit [Assault 4] this turn.",
  type: "spell",
  cost: cost(4),
  domains: ["fury"],
  keywords: [],
  abilities: [
    { ...activated([], grantKeywordFor("assault", "thisTurn", 4)), targeting: { filters: [{ type: "unit" }] } },
    // R820.1.c.2 â€” a non-resource Repeat cost.
    repeat(discardCost()),
  ],
};

export const upstageComedy: CardInstance = {
  id: "upstage-comedy",
  name: "Upstage Comedy",
  text: "[Repeat] [2] Ready a unit.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: [],
  abilities: [
    { ...activated([], ready(0)), targeting: { filters: [{ type: "unit" }] } },
    repeat({ energy: 2 }),
  ],
};

export const vaultBreaker: CardInstance = {
  id: "vault-breaker",
  name: "Vault Breaker",
  text: "[Action] Give a unit [Assault 2] and [Ganking] this turn.",
  type: "spell",
  cost: cost(1, "fury", 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], seq(grantKeywordFor("assault", "thisTurn", 2), grantKeywordFor("ganking", "thisTurn")), "action"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};
