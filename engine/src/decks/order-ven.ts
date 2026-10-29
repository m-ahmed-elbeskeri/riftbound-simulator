/**
 * Collection cards: order-ven. See runs/card-todo/order-ven.json for the card list
 * and runs/card-todo/BRIEF.md for how this file is built.
 *
 * `tests/order-ven.test.ts` fires every triggered and activated ability here
 * and records it in `tests/ledger/order-ven.ts`.
 */
import {
  activated,
  addEnergy,
  additionalCost,
  atBattlefield,
  attachSelf,
  chosenCost,
  createToken,
  dealDamage,
  empower,
  empowered,
  exhaustSelf,
  flow,
  kill,
  modifyMight,
  onlyFor,
  onSource,
  paidAdditionalCost,
  passive,
  preventDamage,
  ready,
  restrictionAura,
  scorePoint,
  seq,
  stun,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** "[Empowered][>] I have +N [M]." */
const whileEmpowered = (amount: number): Ability =>
  passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount }, { when: "empowered" });

/** Kayle, Justified — "+2 [M] for each time I'm [Empowered]", one passive per time. */
const perEmpower = (times: number): Ability =>
  passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "empoweredAtLeast", count: times });

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

export const ambessaRespectedAndFeared: CardInstance = {
  id: "ambessa-respected-and-feared",
  name: "Ambessa, Respected and Feared",
  supertypes: ["champion"],
  tags: ["Ambessa", "Noxus"],
  text: "[Empower] [1][Order][Order] [Empowered][>] I have [Assault 2]. [Empowered][>] When I attack, kill an enemy unit here with less Might than me.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    empower(cost(1, "order", 2)),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "assault", value: 2 }, { when: "empowered" }),
    empowered({
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true, weakerThanSource: true }] },
      effect: kill(0),
    }),
  ],
};

export const aurokGeneral: CardInstance = {
  id: "aurok-general",
  name: "Aurok General",
  tags: ["Trifarian", "Noxus"],
  text: "[Empower] [3][Order] [Empowered][>] Your units that are [Empowered] have +2 [M] (including me).",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    empower(cost(3, "order", 1)),
    empowered(passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "empowered" })),
  ],
};

export const escapedGrayback: CardInstance = {
  id: "escaped-grayback",
  name: "Escaped Grayback",
  tags: ["Noxus"],
  text: "[Empower] - Kill a friendly unit. [Empowered][>] I have +2 [M].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [empower(chosenCost("kill", { type: "unit", controller: "friendly" })), whileEmpowered(2)],
};

export const noxianEmissary: CardInstance = {
  id: "noxian-emissary",
  name: "Noxian Emissary",
  tags: ["Noxus"],
  text: "[Empower] [1][Order] [Empowered][>] [Deathknell][>] Play two 1 [M] Recruit unit tokens to your base.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [
    empower(cost(1, "order", 1)),
    // R428 — [Deathknell] is "when I die"; the Empowered grant is noted with
    // the rest of my rules text as I leave the board (R323.4).
    empowered({ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: createToken("recruit", 2, { to: "base" }) }),
  ],
};

export const kayleJustified: CardInstance = {
  id: "kayle-justified",
  name: "Kayle, Justified",
  supertypes: ["champion"],
  tags: ["Mount Targon", "Kayle"],
  text: "[Empower] [3] I can be [Empowered] up to three times. I have +2 [M] for each time I'm [Empowered]. While I'm [Empowered] three times, I have [Deflect 3] and [Ganking].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    { ...empower(cost(3)), upTo: 3 },
    perEmpower(1),
    perEmpower(2),
    perEmpower(3),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "deflect", value: 3 }, { when: "empoweredAtLeast", count: 3 }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "empoweredAtLeast", count: 3 }),
  ],
};

export const glowstone: CardInstance = {
  id: "glowstone",
  name: "Glowstone",
  text: "[Empower] [A][A] Disempower this, [Exhaust]: Choose a player. They gain control of this and recall it. At the end of your turn, kill this and deal 5 to all units you control.",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: [],
  abilities: [
    empower({ anyPower: 2 }),
    {
      ...activated([{ kind: "disempowerSelf" }, exhaustSelf], { op: "giveSourceControl", targetIndex: 0 }),
      targeting: { filters: [{ type: "player" }] },
    },
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
      effect: seq({ op: "killSelf" }, { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: dealDamage(5, 0) }),
    },
  ],
};

// ---------------------------------------------------------------------------
// Stuns and combat.
// ---------------------------------------------------------------------------

export const kennenKeeperOfBalance: CardInstance = {
  id: "kennen-keeper-of-balance",
  name: "Kennen, Keeper of Balance",
  supertypes: ["champion"],
  tags: ["Yordle", "Ionia", "Kennen"],
  text: "[Hidden] When you play me or I attack, you may pay [2] to [Stun] a unit. While there's a stunned enemy unit here, I have +2 [M].",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["order"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(2) }],
      targeting: { filters: [{ type: "unit" }] },
      effect: stun(0),
    },
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(2) }],
      targeting: { filters: [{ type: "unit" }] },
      effect: stun(0),
    },
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "stunnedEnemyHere" }),
  ],
};

export const leonaDetermined: CardInstance = {
  id: "leona-determined",
  name: "Leona, Determined",
  supertypes: ["champion"],
  tags: ["Leona", "Mount Targon"],
  text: "[Shield] When I attack, stun an enemy unit here.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: ["shield"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: stun(0),
    },
  ],
};

export const masaCrashingThunder: CardInstance = {
  id: "masa-crashing-thunder",
  name: "Masa, Crashing Thunder",
  tags: ["Yordle", "Bandle City"],
  text: "You may pay [Order] as an additional cost to play me. When you play me, if you paid the additional cost, [Stun] an enemy unit at a battlefield.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    additionalCost(cost(0, "order", 1)),
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
      effect: stun(0),
    },
  ],
};

export const hungryWolf: CardInstance = {
  id: "hungry-wolf",
  name: "Hungry Wolf",
  tags: ["Dog", "Freljord"],
  text: "[Order]: Ready me and give me +1 [M] this turn. Use only if you've chosen an enemy unit this turn and only once each turn.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      ...activated([{ kind: "pay", cost: cost(0, "order", 1) }], onSource(seq(ready(0), modifyMight(1, "thisTurn")))),
      when: { kind: "choseEnemyUnitThisTurn" },
      usesPerTurn: 1,
    },
  ],
};

export const reluctantLeader: CardInstance = {
  id: "reluctant-leader",
  name: "Reluctant Leader",
  tags: ["Ionia"],
  text: "When you play another unit, give me +2 [M] this turn.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit", other: true },
      effect: onSource(modifyMight(2, "thisTurn")),
    },
  ],
};

export const sacredProtector: CardInstance = {
  id: "sacred-protector",
  name: "Sacred Protector",
  tags: ["Fae", "Ionia"],
  text: "I don't deal combat damage unless I'm at a battlefield with exactly one other unit you control.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "passive",
      scope: { target: "self" },
      unless: { when: "othersHereExactly", count: 1 },
      modification: { layer: "ability", op: "silenceCombatDamage" },
    },
  ],
};

export const discipleOfShen: CardInstance = {
  id: "disciple-of-shen",
  name: "Disciple of Shen",
  tags: ["Ionia"],
  text: "[Hidden] I have [Shield 3] while I'm at a battlefield with exactly one other unit you control.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["order"],
  keywords: ["hidden"],
  abilities: [
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "shield", value: 3 }, { when: "othersHereExactly", count: 1 }),
  ],
};

export const shenLeaderOfTheKinkouOrder: CardInstance = {
  id: "shen-leader-of-the-kinkou-order",
  name: "Shen, Leader of the Kinkou Order",
  supertypes: ["champion"],
  tags: ["Shen", "Ionia"],
  text: "[Shield] When I hold, if there is exactly one other unit you control here, you score 1 point.",
  type: "unit",
  cost: cost(6, "order", 2),
  might: 7,
  domains: ["order"],
  keywords: ["shield"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      requires: { kind: "friendlyOthersHere", count: 1 },
      effect: scorePoint(1),
    },
  ],
};

export const hornsOfTheDragon: CardInstance = {
  id: "horns-of-the-dragon",
  name: "Horns of the Dragon",
  tags: ["Ionia"],
  text: "[Tank]",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["order"],
  keywords: ["tank"],
  abilities: [],
};

export const soulspinner: CardInstance = {
  id: "soulspinner",
  name: "Soulspinner",
  tags: ["Shadow Isles", "Spider"],
  text: "[Ambush]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: ["ambush"],
  abilities: [],
};

// ---------------------------------------------------------------------------
// Costs, resources and restrictions.
// ---------------------------------------------------------------------------

export const keeperOfLaw: CardInstance = {
  id: "keeper-of-law",
  name: "Keeper of Law",
  tags: ["Shurima"],
  text: "I cost [2][Order] less if you control a battlefield with exactly two units there.",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "costModifier", reduce: { energy: 2, power: { order: 1 } }, when: { kind: "controlsBattlefieldWithUnits", exactly: 2 } }],
};

export const luxCrownguard: CardInstance = {
  id: "lux-crownguard",
  name: "Lux, Crownguard",
  supertypes: ["champion"],
  tags: ["Lux", "Demacia"],
  text: "[Exhaust]: [Reaction] - [Add] [2]. Spend this Energy only to play spells.",
  type: "unit",
  cost: cost(4),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [activated([exhaustSelf], addEnergy(2, onlyFor("spell")), "reaction")],
};

export const fallenFeline: CardInstance = {
  id: "fallen-feline",
  name: "Fallen Feline",
  tags: ["Cat", "Piltover"],
  text: "When you play me, name a spell. While I'm at a battlefield, opponents can't play spells with that name.",
  type: "unit",
  cost: cost(2, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "nameSpell" } },
    restrictionAura("play", "enemy", { match: { type: "spell", sourceNamedSpell: true }, when: atBattlefield }),
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const dragonForm: CardInstance = {
  id: "dragon-form",
  name: "Dragon Form",
  text: "Choose a unit. Its base Might becomes 5 this turn. [Flow] [3]",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: [],
  abilities: [
    flow({ energy: 3 }),
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // R477.1.a.1 — "becomes" is assignment in the trait layer, so anything
      // in the arithmetic layer still applies on top of the new 5.
      effect: { op: "addModifier", targetIndex: 0, modification: { layer: "trait", op: "setMight", amount: 5 }, duration: "thisTurn" },
    },
  ],
};

export const kiBarrier: CardInstance = {
  id: "ki-barrier",
  name: "Ki Barrier",
  text: "[Reaction] Choose a unit. Prevent the next 7 damage that would be dealt to it this turn.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: preventDamage(7, "thisTurn", { targetIndex: 0 }),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const shadySpectacles: CardInstance = {
  id: "shady-spectacles",
  name: "Shady Spectacles",
  tags: ["Equipment"],
  text: "[Equip] [1][Order] As this is attached to a unit, choose another friendly unit. The equipped unit becomes a copy of that unit for as long as this is attached to it.",
  type: "gear",
  cost: cost(4),
  domains: ["order"],
  keywords: [],
  attachment: { mightBonus: 0, copiesLinkedUnit: true },
  abilities: [
    {
      // R818.1.b's Equip. "As this is attached to a unit, choose another
      // friendly unit" is asked by the attach itself (`copiesLinkedUnit`), so
      // Weaponmaster, Quick-Draw and every other way of attaching ask it too.
      kind: "activated",
      timing: "default",
      costs: [{ kind: "pay", cost: cost(1, "order", 1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: attachSelf(0),
    },
  ],
};
