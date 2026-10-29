/**
 * Collection cards: body-sfd. Body cards from Spiritforged (SFD) that no
 * built-in deck list uses. Registered in `collection.ts`;
 * `tests/body-sfd.test.ts` fires every ability here and records it in the
 * ledger (`tests/ledger/body-sfd.ts`). See runs/card-todo/body-sfd.json for the
 * card list and runs/card-todo/BRIEF.md for how this file is built.
 */
import {
  activated,
  additionalCost,
  addPower,
  attachSelf,
  buff,
  channel,
  createToken,
  dealMightDamage,
  draw,
  entersReady,
  exhaustSelf,
  mutualDamage,
  onSource,
  paidAdditionalCost,
  passive,
  playPermission,
  repeat,
  scorePoint,
  seq,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const BODY = cost(0, "body", 1);
const played = { on: "unitPlayed", subject: "self" } as const;

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});
/** "When I conquer" / "When I hold" on the equipped unit (R471.2.a, R718.3). */
const onScore = (method: "conquer" | "hold", effect: Effect): Ability => ({
  kind: "triggered",
  trigger: { on: "battlefieldScored", subject: "here", method },
  effect,
});

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const combatChef: CardInstance = {
  id: "combat-chef",
  name: "Combat Chef",
  tags: ["Demacia"],
  text: "[Weaponmaster]",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [],
};

export const veteranPoro: CardInstance = {
  id: "veteran-poro",
  name: "Veteran Poro",
  tags: ["Poro", "Freljord"],
  text: "[Weaponmaster]",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [],
};

export const laurentBladekeeper: CardInstance = {
  id: "laurent-bladekeeper",
  name: "Laurent Bladekeeper",
  tags: ["Demacia"],
  text: "[Ganking]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: ["ganking"],
  abilities: [],
};

export const dauntlessVanguard: CardInstance = {
  id: "dauntless-vanguard",
  name: "Dauntless Vanguard",
  tags: ["Elite", "Demacia"],
  text: "You may play me to an occupied enemy battlefield.",
  type: "unit",
  cost: cost(4, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [playPermission({ kind: "occupiedEnemyBattlefield" })],
};

export const direwing: CardInstance = {
  id: "direwing",
  name: "Direwing",
  tags: ["Dragon", "Demacia"],
  text: "I enter ready if you control another Dragon.",
  type: "unit",
  cost: cost(7),
  might: 7,
  domains: ["body"],
  keywords: [],
  // R369.3 — a conditional "I enter ready", Breakneck Mech's shape.
  abilities: [entersReady({ kind: "controlsOtherUnits", atLeast: 1, tag: "Dragon" })],
};

export const jaullFish: CardInstance = {
  id: "jaull-fish",
  name: "Jaull-Fish",
  tags: ["Bilgewater"],
  text: "[Accelerate] I cost [2] less for each of your [Mighty] units.",
  type: "unit",
  cost: cost(7, "body", 2),
  might: 6,
  domains: ["body"],
  keywords: ["accelerate"],
  abilities: [{ kind: "costModifier", reduce: { energy: 2 }, perMightyUnit: true }],
};

export const buhruCaptain: CardInstance = {
  id: "buhru-captain",
  name: "Buhru Captain",
  tags: ["Bilgewater"],
  text: "When you play me, you may draw 1 or buff me.",
  type: "unit",
  cost: cost(3, "body", 1),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      optional: true,
      effect: draw(1),
      modes: [{ effect: draw(1) }, { effect: onSource(buff(0)) }],
    },
  ],
};

export const seaMonkey: CardInstance = {
  id: "sea-monkey",
  name: "Sea Monkey",
  tags: ["Pirate", "Bilgewater"],
  text: "You may pay [1] as an additional cost to play me. When you play me, if you paid the additional cost, buff me.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: [],
  abilities: [
    additionalCost(cost(1)),
    // R383.2.a.1 — the "if" right after the condition gates the trigger itself.
    { kind: "triggered", trigger: played, requires: paidAdditionalCost, effect: onSource(buff(0)) },
  ],
};

export const faeDragon: CardInstance = {
  id: "fae-dragon",
  name: "Fae Dragon",
  tags: ["Fae", "Dragon", "Bandle City"],
  text: "When you play me, buff up to four friendly units. When you spend a buff, play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(7, "body", 1),
  might: 7,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      // "Up to four" is four optional choices (R355.13), none repeating.
      kind: "triggered",
      trigger: played,
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", optional: true },
          { type: "unit", controller: "friendly", optional: true, distinct: true },
          { type: "unit", controller: "friendly", optional: true, distinct: true },
          { type: "unit", controller: "friendly", optional: true, distinct: true },
        ],
      },
      effect: seq(buff(0), buff(1), buff(2), buff(3)),
    },
    // R701–705 — one trigger per buff spent, several spent at once included
    // (`eachEvent`: Kraken Hunter, Albus Ferros); the Gold enters exhausted (R184.1).
    { kind: "triggered", trigger: { on: "buffSpent", subject: "friendly" }, eachEvent: true, effect: createToken("gold", 1) },
  ],
};

export const katoTheArm: CardInstance = {
  id: "kato-the-arm",
  name: "Kato the Arm",
  tags: ["Noxus"],
  text: "[Deflect] When I move to a battlefield, give another friendly unit my keywords and +[M] equal to my Might this turn.",
  type: "unit",
  cost: cost(4, "body", 1),
  might: 3,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      // Spiritforged errata (2026-01-14): "another friendly unit", so never
      // Kato himself; with no other friendly unit it has no choice to make
      // and leaves the chain (R355.8).
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: { op: "lendKeywordsAndMight", targetIndex: 0, duration: "thisTurn" },
    },
  ],
};

export const yordleExplorer: CardInstance = {
  id: "yordle-explorer",
  name: "Yordle Explorer",
  tags: ["Yordle", "Bandle City"],
  text: "When you play a card with Power cost [A][A] or more, draw 1.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly", minPower: 2 }, effect: draw(1) }],
};

export const jaxUnrelenting: CardInstance = {
  id: "jax-unrelenting",
  name: "Jax, Unrelenting",
  supertypes: ["champion"],
  tags: ["Jax", "Icathia"],
  text: "[Weaponmaster] When you attach an Equipment to me, you may pay [1] to draw 1.",
  type: "unit",
  cost: cost(4, "body", 1),
  might: 3,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [
    // R383.3.b — the [1] after "you may" is the trigger's base cost.
    { kind: "triggered", trigger: { on: "attachedTo", subject: "self" }, optional: true, costs: [{ kind: "pay", cost: cost(1) }], effect: draw(1) },
  ],
};

export const yoneBlademaster: CardInstance = {
  id: "yone-blademaster",
  name: "Yone, Blademaster",
  supertypes: ["champion"],
  tags: ["Yone", "Ionia", "Demon"],
  text: "[Weaponmaster] When I conquer a battlefield that was uncontrolled, deal damage equal to my Might to an enemy unit in a base.",
  type: "unit",
  cost: cost(5, "body", 1),
  might: 5,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [
    {
      // Spiritforged errata (2026-01-14): "a battlefield that was
      // uncontrolled", where it said "an open battlefield" (R170.11.c,
      // unoccupied as well). A battlefield nobody controlled, won by combat
      // against units standing there, now counts.
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer", uncontrolled: true },
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "base" }] },
      effect: dealMightDamage("source", 0),
    },
  ],
};

export const akshanMischievous: CardInstance = {
  id: "akshan-mischievous",
  name: "Akshan, Mischievous",
  supertypes: ["champion"],
  tags: ["Akshan", "Shurima", "Sentinel"],
  text: "[Weaponmaster] You may pay [Body][Body] as an additional cost to play me. When you play me, if you paid the additional cost, move an enemy gear to your base. You control it until I leave the board. If it's an Equipment, attach it to me.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [
    additionalCost(cost(0, "body", 2)),
    {
      kind: "triggered",
      trigger: played,
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "gear", controller: "enemy" }] },
      effect: { op: "stealGear", targetIndex: 0 },
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const hereToHelp: CardInstance = {
  id: "here-to-help",
  name: "Here to Help",
  text: "[Hidden] [Action] You may play a unit from hand to a battlefield you control, reducing its cost by [3].",
  type: "spell",
  cost: cost(2, "body", 1),
  domains: ["body"],
  keywords: ["hidden", "action"],
  // The unit's own optional additional cost ([Accelerate]) is offered as it is
  // played, when it is paid in resources (mechanic-survey.md).
  abilities: [activated([], { op: "playUnitFromHandTo", reduceEnergy: 3 }, "action")],
};

export const marchingOrders: CardInstance = {
  id: "marching-orders",
  name: "Marching Orders",
  text: "[Action] [Repeat] [3] Choose a friendly unit anywhere and an enemy unit at a battlefield. They deal damage equal to their Mights to each other.",
  type: "spell",
  cost: cost(3),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    repeat({ energy: 3 }),
    {
      ...activated([], mutualDamage(0, 1), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy", location: "battlefield" }] },
    },
  ],
};

export const showOfStrength: CardInstance = {
  id: "show-of-strength",
  name: "Show of Strength",
  text: "[Reaction] Draw 1 for each of your [Mighty] units.",
  type: "spell",
  cost: cost(2, "body", 1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [activated([], { op: "draw", count: 1, perFriendlyMighty: true }, "reaction")],
};

export const strikeDown: CardInstance = {
  id: "strike-down",
  name: "Strike Down",
  text: "Choose an equipped friendly unit. It deals damage equal to its Might to an enemy unit. Then detach an Equipment from it.",
  type: "spell",
  cost: cost(3, "body", 1),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated([], seq(dealMightDamage(0, 1), { op: "detachOneFrom", targetIndex: 0 })),
      targeting: { filters: [{ type: "unit", controller: "friendly", equipped: true }, { type: "unit", controller: "enemy" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const ancientHenge: CardInstance = {
  id: "ancient-henge",
  name: "Ancient Henge",
  text: "Exhaust: [Reaction] Pay any amount of Energy to [Add] that much [A].",
  type: "gear",
  cost: cost(2, "body", 1),
  domains: ["body"],
  keywords: [],
  // The amount is chosen as it resolves (mechanic-survey.md).
  abilities: [activated([exhaustSelf], { op: "payXEnergyAddPower" }, "reaction")],
};

export const sealOfStrength: CardInstance = {
  id: "seal-of-strength",
  name: "Seal of Strength",
  text: "Exhaust: [Reaction] [Add] [Body].",
  type: "gear",
  cost: cost(0, "body", 1),
  domains: ["body"],
  keywords: [],
  abilities: [activated([exhaustSelf], addPower("body", 1), "reaction")],
};

export const petriciteMonument: CardInstance = {
  id: "petricite-monument",
  name: "Petricite Monument",
  text: "[Temporary] Friendly units have [Deflect].",
  type: "gear",
  cost: cost(2),
  domains: ["body"],
  keywords: ["temporary"],
  abilities: [passive({ target: "friendlyUnits" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" })],
};

export const doransBlade: CardInstance = {
  id: "dorans-blade",
  name: "Doran's Blade",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+2 [M])",
  type: "gear",
  cost: cost(2),
  domains: ["body"],
  keywords: [],
  attachment: { mightBonus: 2 },
  abilities: [equip(BODY)],
};

export const hexdrinker: CardInstance = {
  id: "hexdrinker",
  name: "Hexdrinker",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+1 [M]) [Deflect]",
  type: "gear",
  cost: cost(2),
  domains: ["body"],
  keywords: [],
  attachment: { mightBonus: 1, keywords: ["deflect"] },
  abilities: [equip(BODY)],
};

export const warmogsArmor: CardInstance = {
  id: "warmogs-armor",
  name: "Warmog's Armor",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+1 [M]) When I conquer, buff me.",
  type: "gear",
  cost: cost(1),
  domains: ["body"],
  keywords: [],
  // R718.3 — "me" is the unit it is attached to, the ability's source.
  attachment: { mightBonus: 1, abilities: [onScore("conquer", onSource(buff(0)))] },
  abilities: [equip(BODY)],
};

export const boneshiver: CardInstance = {
  id: "boneshiver",
  name: "Boneshiver",
  tags: ["Equipment"],
  text: "[Equip] [1][Body] (+2 [M]) When I conquer, channel 1 rune exhausted.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  attachment: { mightBonus: 2, abilities: [onScore("conquer", channel(1, { exhausted: true }))] },
  abilities: [equip(cost(1, "body", 1))],
};

export const trinityForce: CardInstance = {
  id: "trinity-force",
  name: "Trinity Force",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+2 [M]) When I hold, score 1 point.",
  type: "gear",
  cost: cost(4),
  domains: ["body"],
  keywords: [],
  attachment: { mightBonus: 2, abilities: [onScore("hold", scorePoint(1))] },
  abilities: [equip(BODY)],
};
