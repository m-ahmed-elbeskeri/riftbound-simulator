/**
 * Collection cards: body-unl. See runs/card-todo/body-unl.json for the card list
 * and runs/card-todo/BRIEF.md for how this file is built.
 *
 * Body cards from Unleashed (UNL). `tests/body-unl.test.ts` fires every
 * triggered and activated ability here and records it in the ledger.
 */
import {
  activated,
  addEnergy,
  attachSelf,
  buff,
  draw,
  exhaustSelf,
  gainXP,
  modifyMight,
  mutualDamage,
  onSource,
  passive,
  playPermission,
  ready,
  readyRunes,
  restrict,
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
const played = { on: "unitPlayed", subject: "self" } as const;

// ---------------------------------------------------------------------------
// Keywords, XP and [Level].
// ---------------------------------------------------------------------------

export const arachnoidHorror: CardInstance = {
  id: "arachnoid-horror",
  name: "Arachnoid Horror",
  tags: ["Shadow Isles", "Spider"],
  text: "[Hunt 2] I can be played to an occupied battlefield if an enemy unit is alone there. Friendly units can be played to an occupied battlefield if an enemy unit is alone there.",
  type: "unit",
  cost: cost(6, "body", 1),
  might: 6,
  hunt: 2,
  domains: ["body"],
  keywords: ["hunt"],
  abilities: [
    // R355.2.b — a permission read off the card in hand, and one granted from
    // the board to every unit its controller plays (Miss Fortune's shape).
    playPermission({ kind: "enemyAlone" }),
    { kind: "playPermission", permission: { kind: "enemyAlone" }, forFriendlyUnits: true },
  ],
};

export const concentrate: CardInstance = {
  id: "concentrate",
  name: "Concentrate",
  text: "Draw 2. [Level 6][>] This costs [2] less. [Level 11][>] This costs [4] less instead.",
  type: "spell",
  cost: cost(5),
  domains: ["body"],
  keywords: [],
  abilities: [
    // R824 — each tier replaces the one before ("instead"), so they are bands.
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "hasXP", atLeast: 6, below: 11 } },
    { kind: "costModifier", reduce: { energy: 4 }, when: { kind: "hasXP", atLeast: 11 } },
    activated([], draw(2)),
  ],
};

export const crowdFavorite: CardInstance = {
  id: "crowd-favorite",
  name: "Crowd Favorite",
  tags: ["Noxus"],
  text: "[Hunt] Spend 2 XP: [Buff] me.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: ["hunt"],
  abilities: [activated([{ kind: "spendXP", amount: 2 }], onSource(buff(0)))],
};

export const demacianDiplomat: CardInstance = {
  id: "demacian-diplomat",
  name: "Demacian Diplomat",
  tags: ["Demacia"],
  text: "When you play me, gain 1 XP.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: gainXP(1) }],
};

export const gemhandHunter: CardInstance = {
  id: "gemhand-hunter",
  name: "Gemhand Hunter",
  tags: ["Yordle", "Mount Targon"],
  // The card data ends this text with a stray "ambush" after the reminder
  // text; it prints no [Ambush] and none is given here.
  text: "[Hunt] [Level 6][>] I have +1 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: ["hunt"],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 6 })],
};

export const targonianVisionary: CardInstance = {
  id: "targonian-visionary",
  name: "Targonian Visionary",
  tags: ["Mount Targon"],
  text: "[Level 11][>] I have +4 [M].",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["body"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 4 }, { when: "xpAtLeast", amount: 11 })],
};

export const toweringCombatant: CardInstance = {
  id: "towering-combatant",
  name: "Towering Combatant",
  tags: ["Shurima"],
  text: "[Shield 2] [Tank]",
  type: "unit",
  cost: cost(4),
  might: 3,
  shield: 2,
  domains: ["body"],
  keywords: ["shield", "tank"],
  abilities: [],
};

export const voraciousGromp: CardInstance = {
  id: "voracious-gromp",
  name: "Voracious Gromp",
  tags: ["Freljord"],
  text: "[Hunt 3]",
  type: "unit",
  cost: cost(5),
  might: 5,
  hunt: 3,
  domains: ["body"],
  keywords: ["hunt"],
  abilities: [],
};

export const wilyNewtfish: CardInstance = {
  id: "wily-newtfish",
  name: "Wily Newtfish",
  tags: ["Bilgewater"],
  text: "If you've gained XP this turn, I have +1 [M] and [Ganking].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "gainedXPThisTurn" }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "gainedXPThisTurn" }),
  ],
};

export const determinedSentry: CardInstance = {
  id: "determined-sentry",
  name: "Determined Sentry",
  tags: ["Yordle", "Bandle City"],
  text: "I can't move to base.",
  type: "unit",
  cost: cost(1),
  might: 1,
  domains: ["body"],
  keywords: [],
  abilities: [restrict({ what: "move", to: "base" })],
};

export const nilahJoyfulAscetic: CardInstance = {
  id: "nilah-joyful-ascetic",
  name: "Nilah, Joyful Ascetic",
  supertypes: ["champion"],
  tags: ["Nilah", "Kathkan", "Demon"],
  text: "[Accelerate] [Ganking] When I move, gain 1 XP.",
  type: "unit",
  cost: cost(3, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: ["accelerate", "ganking"],
  abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: gainXP(1) }],
};

// ---------------------------------------------------------------------------
// Resources and readying.
// ---------------------------------------------------------------------------

export const dragonsoulSage: CardInstance = {
  id: "dragonsoul-sage",
  name: "Dragonsoul Sage",
  tags: ["Ionia"],
  text: "[Reaction][>] Exhaust: [Add] [1].",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["body"],
  keywords: [],
  abilities: [activated([exhaustSelf], addEnergy(1), "reaction")],
};

export const gentleGemdragon: CardInstance = {
  id: "gentle-gemdragon",
  name: "Gentle Gemdragon",
  tags: ["Dragon", "Mount Targon"],
  text: "When you play me or another Dragon, ready up to 2 runes.",
  type: "unit",
  cost: cost(8),
  might: 8,
  domains: ["body"],
  keywords: [],
  abilities: [
    // "Me or another Dragon": it is a Dragon itself, so one trigger on any
    // friendly Dragon covers both. "Up to" readies as many as are exhausted.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", tag: "Dragon" }, effect: readyRunes(2) },
  ],
};

export const bloodRose: CardInstance = {
  id: "blood-rose",
  name: "Blood Rose",
  text: "When you play a unit, you may pay [1] to gain 1 XP. Spend 3 XP, Exhaust: Ready a unit.",
  type: "gear",
  cost: cost(1),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit" },
      // R383.3.b — the cost after "you may" is the trigger's base cost.
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }],
      effect: gainXP(1),
    },
    {
      ...activated([{ kind: "spendXP", amount: 3 }, exhaustSelf], ready(0)),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const huntersMachete: CardInstance = {
  id: "hunters-machete",
  name: "Hunter's Machete",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+2 [M]) [Hunt]",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  attachment: {
    mightBonus: 2,
    // R718.3 — the Effect Text, appended to the unit it is attached to.
    keywords: ["hunt"],
  },
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [{ kind: "pay", cost: cost(0, "body", 1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: attachSelf(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Combat and moving.
// ---------------------------------------------------------------------------

const grimResolveXP: Ability = {
  kind: "triggered",
  trigger: { on: "combatWon", subject: "self" },
  effect: gainXP(2),
};

export const grimResolve: CardInstance = {
  id: "grim-resolve",
  name: "Grim Resolve",
  text: "[Action] Give a friendly unit +3 [M] this turn. When it wins a combat this turn, gain 2 XP.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          modifyMight(3, "thisTurn"),
          // A triggered ability granted to the unit for the turn; its
          // controller is the unit's, who is the caster (a friendly unit).
          { op: "addModifier", targetIndex: 0, modification: { layer: "ability", op: "grantAbility", ability: grimResolveXP }, duration: "thisTurn" },
        ),
        "action",
      ),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const imposingChallenger: CardInstance = {
  id: "imposing-challenger",
  name: "Imposing Challenger",
  tags: ["Ionia"],
  text: "When I move, you may move an enemy unit here with less Might than me to a different battlefield.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      optional: true,
      // "Here" is where it has just arrived; the destination is a battlefield
      // other than that one (R446.1).
      targeting: {
        filters: [
          { type: "unit", controller: "enemy", atSource: true, weakerThanSource: true },
          { type: "battlefield", notLocationOf: 0 },
        ],
      },
      effect: { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
    },
  ],
};

export const callToBattle: CardInstance = {
  id: "call-to-battle",
  name: "Call to Battle",
  text: "Move a unit you control to a battlefield you control. Then, choose an opponent. They move a unit they control to the same battlefield.",
  type: "spell",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
          { op: "playerMovesOwnUnit", playerIndex: 2, battlefieldIndex: 1 },
        ),
      ),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "battlefield", controller: "friendly", notLocationOf: 0 },
          { type: "player", controller: "enemy" },
        ],
      },
    },
  ],
};

export const stareDown: CardInstance = {
  id: "stare-down",
  name: "Stare Down",
  text: "Choose a friendly unit and a battlefield. Move all enemy units at that battlefield with less Might than the chosen unit to their base. Gain 1 XP.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated([], seq({ op: "sendWeakerEnemiesHome", unitIndex: 0, battlefieldIndex: 1 }, gainXP(1))),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "battlefield" }] },
    },
  ],
};

export const clashOfGiants: CardInstance = {
  id: "clash-of-giants",
  name: "Clash of Giants",
  text: "Choose two units. They deal damage equal to their Mights to each other.",
  type: "spell",
  cost: cost(6, "body", 2),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated([], mutualDamage(0, 1)),
      // "Two units" — two different ones.
      targeting: { filters: [{ type: "unit" }, { type: "unit", notChosen: 0 }] },
    },
  ],
};

export const elderDragon: CardInstance = {
  id: "elder-dragon",
  name: "Elder Dragon",
  tags: ["Dragon", "Demacia"],
  text: "Any amount of your damage is enough to kill enemy units. When you play me, choose up to one enemy unit at each location. Deal 1 to them.",
  type: "unit",
  cost: cost(12, "body", 4),
  might: 10,
  domains: ["body"],
  keywords: [],
  abilities: [
    // R142.4.c — the rules' own example of altered Lethal Damage.
    passive({ target: "self" }, { layer: "ability", op: "anyDamageLethal" }),
    { kind: "triggered", trigger: played, effect: { op: "damageOnePerLocation", amount: 1 } },
  ],
};

// ---------------------------------------------------------------------------
// Reactions.
// ---------------------------------------------------------------------------

export const disposalOrder: CardInstance = {
  id: "disposal-order",
  name: "Disposal Order",
  text: "[Reaction] Choose one: Choose up to 3 cards from opponents' trashes. Their owners recycle them. / Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], draw(1), "reaction"),
      modes: [{ effect: { op: "recycleFromOpponentTrashes", count: 3 } }, { effect: draw(1) }],
    },
  ],
};

export const repulse: CardInstance = {
  id: "repulse",
  name: "Repulse",
  text: "[Reaction] Choose a friendly unit at a battlefield. Counter an enemy spell or ability that chooses it and no other friendly unit.",
  type: "spell",
  cost: cost(1, "body", 1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], { op: "counterSpell", targetIndex: 1, orAbility: true }, "reaction"),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", location: "battlefield" },
          { type: "spellOnChain", controller: "enemy", orAbility: true, choosesOnlyFriendlyAt: 0 },
        ],
      },
    },
  ],
};
