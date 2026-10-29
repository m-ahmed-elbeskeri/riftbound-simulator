/**
 * Collection cards: body-ogn. Body cards from Origins (OGN, and its starter
 * decks OGS) that no built-in deck list uses. See runs/card-todo/body-ogn.json
 * for the card list; `tests/body-ogn.test.ts` fires every ability here and
 * records it in the ledger (`tests/ledger/body-ogn.ts`).
 */
import {
  activated,
  additionalCost,
  buff,
  channel,
  chosenCost,
  costAura,
  dealDamage,
  draw,
  entersReady,
  grantKeywordFor,
  ifThen,
  kill,
  modifyMight,
  mode,
  mutualDamage,
  onSource,
  passive,
  playPermission,
  preventDamage,
  ready,
  seq,
  stun,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

const played = { on: "unitPlayed", subject: "self" } as const;
const attacks = { on: "designated", subject: "self", designation: "attacker" } as const;

// ---------------------------------------------------------------------------
// Vanilla and keyword units.
// ---------------------------------------------------------------------------

export const mountainDrake: CardInstance = {
  id: "mountain-drake",
  name: "Mountain Drake",
  tags: ["Dragon"],
  text: "",
  type: "unit",
  cost: cost(9),
  might: 10,
  domains: ["body"],
  keywords: [],
  abilities: [],
};

export const pakaaCub: CardInstance = {
  id: "pakaa-cub",
  name: "Pakaa Cub",
  tags: ["Cat", "Ixtal"],
  text: "[Hidden]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: ["hidden"],
  abilities: [],
};

export const yiHoned: CardInstance = {
  id: "yi-honed",
  name: "Yi, Honed",
  supertypes: ["champion"],
  tags: ["Master Yi", "Ionia"],
  text: "[Ganking] I enter ready.",
  type: "unit",
  cost: cost(7, "body", 1),
  might: 6,
  domains: ["body"],
  keywords: ["ganking"],
  abilities: [entersReady()],
};

export const deadbloomPredator: CardInstance = {
  id: "deadbloom-predator",
  name: "Deadbloom Predator",
  tags: ["Shadow Isles"],
  text: "[Deflect] You may play me to an occupied enemy battlefield.",
  type: "unit",
  cost: cost(8, "body", 2),
  might: 8,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [playPermission({ kind: "occupiedEnemyBattlefield" })],
};

// ---------------------------------------------------------------------------
// Buffs.
// ---------------------------------------------------------------------------

export const bilgewaterBully: CardInstance = {
  id: "bilgewater-bully",
  name: "Bilgewater Bully",
  tags: ["Bilgewater"],
  text: "While I'm buffed, I have [Ganking].",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["body"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "buffed" })],
};

export const leeSinCentered: CardInstance = {
  id: "lee-sin-centered",
  name: "Lee Sin, Centered",
  supertypes: ["champion"],
  tags: ["Lee Sin", "Ionia"],
  text: "[Accelerate] Other buffed friendly units at my battlefield have +2 [M].",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["body"],
  keywords: ["accelerate"],
  // "At my battlefield" — `here`, which a source in its base reads as its base;
  // R170 makes only a battlefield one, so it applies only while he is at one.
  abilities: [
    {
      ...passive({ target: "otherFriendlyUnits", here: true }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "buffed" }),
      sourceAt: "battlefield",
    },
  ],
};

export const cithriaOfCloudfield: CardInstance = {
  id: "cithria-of-cloudfield",
  name: "Cithria of Cloudfield",
  tags: ["Elite", "Demacia"],
  text: "When you play another unit, buff me.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["body"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit", other: true }, effect: onSource(buff(0)) },
  ],
};

export const kinkouMonk: CardInstance = {
  id: "kinkou-monk",
  name: "Kinkou Monk",
  tags: ["Ionia"],
  text: "When you play me, buff up to two other friendly units.",
  type: "unit",
  cost: cost(4, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      // "Up to two" is two optional choices (R355.13), the second not the first.
      kind: "triggered",
      trigger: played,
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", excludeSource: true, optional: true },
          { type: "unit", controller: "friendly", excludeSource: true, optional: true, notChosen: 0 },
        ],
      },
      effect: seq(buff(0), buff(1)),
    },
  ],
};

export const wildclawShaman: CardInstance = {
  id: "wildclaw-shaman",
  name: "Wildclaw Shaman",
  tags: ["Freljord"],
  text: "When you play me, you may spend a buff to buff me and ready me.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — "spend a buff to" is the ability's base cost, paid as it
      // finalizes; R355.10.c.1's own example ("you may spend a buff to move a
      // friendly unit" targets "the friendly unit, but not the buff"). Which
      // buff is the controller's choice (`chooseCost`), and with none to
      // spend the ability is declined (R383.3.b.1).
      kind: "triggered",
      trigger: played,
      optional: true,
      costs: [chosenCost("spendBuff", { type: "unit", controller: "friendly" }, 1)],
      effect: onSource(seq(buff(0), ready(0))),
    },
  ],
};

export const krakenHunter: CardInstance = {
  id: "kraken-hunter",
  name: "Kraken Hunter",
  tags: ["Pirate", "Bilgewater"],
  text: "[Accelerate] [Assault] As you play me, you may spend any number of buffs as an additional cost. Reduce my cost by [Body] for each buff you spend.",
  type: "unit",
  cost: cost(3, "body", 2),
  might: 5,
  domains: ["body"],
  keywords: ["accelerate", "assault"],
  abilities: [
    // "Any number" includes none (R355.8), so it needs no separate "may" and
    // stays apart from [Accelerate]'s optional cost.
    additionalCost(
      { kind: "chosen", does: "spendBuff", from: { type: "unit", controller: "friendly" }, count: "any", reducePlayCost: { power: { body: 1 } } },
      false,
    ),
  ],
};

export const arenaBar: CardInstance = {
  id: "arena-bar",
  name: "Arena Bar",
  text: "[Exhaust]: Buff an exhausted friendly unit.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    { ...activated([{ kind: "exhaustSelf" }], buff(0)), targeting: { filters: [{ type: "unit", controller: "friendly", exhausted: true }] } },
  ],
};

export const mistfall: CardInstance = {
  id: "mistfall",
  name: "Mistfall",
  text: "When you buff a friendly unit, you may pay [Body] and exhaust this to ready it.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "buffed", subject: "friendly" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "body", 1) }, { kind: "exhaustSelf" }],
      targetsSubject: true,
      effect: ready(0),
    },
  ],
};

export const overtOperation: CardInstance = {
  id: "overt-operation",
  name: "Overt Operation",
  text: "[Action] For each friendly unit, you may spend its buff to ready it. Then buff all friendly units.",
  type: "spell",
  cost: cost(5, "body", 2),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    activated(
      [],
      seq({ op: "spendBuffsToReady" }, { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: buff(0) }),
      "action",
    ),
  ],
};

export const wallop: CardInstance = {
  id: "wallop",
  name: "Wallop",
  text: "[Action] As you play this, you may spend a buff as an additional cost. If you do, ignore this spell's cost. Ready a unit.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    { ...additionalCost(chosenCost("spendBuff", { type: "unit", controller: "friendly" }, 1)), ignoresBaseCost: true },
    { ...activated([], ready(0), "action"), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const udyrWildman: CardInstance = {
  id: "udyr-wildman",
  name: "Udyr, Wildman",
  supertypes: ["champion"],
  tags: ["Udyr", "Freljord"],
  text: "Spend my buff: Choose one you've not chosen this turn - Deal 2 to a unit at a battlefield. Stun a unit at a battlefield. Ready me. Give me [Ganking] this turn.",
  type: "unit",
  cost: cost(6, "body", 1),
  might: 6,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [{ kind: "spendBuff" }],
      effect: dealDamage(2),
      modesOncePerTurn: true,
      modes: [
        mode(dealDamage(2), { filters: [{ type: "unit", location: "battlefield" }] }),
        mode(stun(0), { filters: [{ type: "unit", location: "battlefield" }] }),
        mode({ op: "readySelf" }),
        mode(onSource(grantKeywordFor("ganking", "thisTurn"))),
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Fights.
// ---------------------------------------------------------------------------

export const challenge: CardInstance = {
  id: "challenge",
  name: "Challenge",
  text: "[Action] Choose a friendly unit and an enemy unit. They deal damage equal to their Mights to each other.",
  type: "spell",
  cost: cost(2, "body", 1),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], mutualDamage(0, 1), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy" }] },
    },
  ],
};

export const gentlemensDuel: CardInstance = {
  id: "gentlemens-duel",
  name: "Gentlemen's Duel",
  text: "[Action] Give a friendly unit +3 [M] this turn. Then choose an enemy unit. They deal damage equal to their Mights to each other.",
  type: "spell",
  cost: cost(6, "body", 1),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    {
      // Both choices are made as the spell is played (R355.5).
      ...activated([], seq(modifyMight(3, "thisTurn"), mutualDamage(0, 1)), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy" }] },
    },
  ],
};

export const carnivorousSnapvine: CardInstance = {
  id: "carnivorous-snapvine",
  name: "Carnivorous Snapvine",
  tags: ["Shadow Isles"],
  text: "When you play me, choose an enemy unit at a battlefield. We deal damage equal to our Mights to each other.",
  type: "unit",
  cost: cost(5, "body", 2),
  might: 6,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
      effect: { op: "mutualDamage", targetIndex: 0, otherIndex: 0, withSource: true },
    },
  ],
};

// ---------------------------------------------------------------------------
// Attacks.
// ---------------------------------------------------------------------------

export const aniviaPrimal: CardInstance = {
  id: "anivia-primal",
  name: "Anivia, Primal",
  supertypes: ["champion"],
  tags: ["Bird", "Anivia", "Freljord"],
  text: "When I attack, deal 3 to all enemy units here.",
  type: "unit",
  cost: cost(7, "body", 2),
  might: 8,
  domains: ["body"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: attacks, effect: { op: "eachUnitHere", controller: "enemy", effect: dealDamage(3) } }],
};

export const crackshotCorsair: CardInstance = {
  id: "crackshot-corsair",
  name: "Crackshot Corsair",
  tags: ["Pirate", "Bilgewater"],
  text: "When I attack, deal 1 to an enemy unit here.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: attacks,
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: dealDamage(1),
    },
  ],
};

export const duneDrake: CardInstance = {
  id: "dune-drake",
  name: "Dune Drake",
  tags: ["Dragon", "Shurima"],
  text: "When I attack, give me +2 [M] this turn if there is a ready enemy unit here.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["body"],
  keywords: [],
  // The "if" follows the instruction, so it is asked on resolution (R383.2.a.1).
  abilities: [
    { kind: "triggered", trigger: attacks, effect: ifThen({ kind: "readyEnemyHere" }, onSource(modifyMight(2, "thisTurn"))) },
  ],
};

export const warwickHunter: CardInstance = {
  id: "warwick-hunter",
  name: "Warwick, Hunter",
  supertypes: ["champion"],
  tags: ["Dog", "Warwick", "Zaun"],
  text: "I enter ready. When I attack, kill all damaged enemy units here.",
  type: "unit",
  cost: cost(6, "body", 1),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [
    entersReady(),
    { kind: "triggered", trigger: attacks, effect: { op: "eachUnitHere", controller: "enemy", damaged: true, effect: kill(0) } },
  ],
};

// ---------------------------------------------------------------------------
// Damage spells.
// ---------------------------------------------------------------------------

export const cannonBarrage: CardInstance = {
  id: "cannon-barrage",
  name: "Cannon Barrage",
  text: "[Reaction] Deal 2 to all enemy units in combat.",
  type: "spell",
  cost: cost(2, "body", 1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [
    activated([], { op: "eachUnitHere", atBattlefields: true, inCombat: true, controller: "enemy", effect: dealDamage(2) }, "reaction"),
  ],
};

export const flurryOfBlades: CardInstance = {
  id: "flurry-of-blades",
  name: "Flurry of Blades",
  text: "[Reaction] Deal 1 to all units at battlefields.",
  type: "spell",
  cost: cost(1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [activated([], { op: "eachUnitHere", atBattlefields: true, effect: dealDamage(1) }, "reaction")],
};

export const unyieldingSpirit: CardInstance = {
  id: "unyielding-spirit",
  name: "Unyielding Spirit",
  text: "[Reaction] Prevent all spell and ability damage this turn.",
  type: "spell",
  cost: cost(1, "body", 1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [activated([], preventDamage("all", "thisTurn", { from: "spellOrAbility" }), "reaction")],
};

export const primalStrength: CardInstance = {
  id: "primal-strength",
  name: "Primal Strength",
  text: "[Action] Give a unit +7 [M] this turn.",
  type: "spell",
  cost: cost(4, "body", 1),
  domains: ["body"],
  keywords: ["action"],
  abilities: [{ ...activated([], modifyMight(7, "thisTurn"), "action"), targeting: { filters: [{ type: "unit" }] } }],
};

// ---------------------------------------------------------------------------
// Runes and cards.
// ---------------------------------------------------------------------------

export const catalystOfAeons: CardInstance = {
  id: "catalyst-of-aeons",
  name: "Catalyst of Aeons",
  text: "Channel 2 runes exhausted. If you couldn't channel 2 runes this way, draw 1.",
  type: "spell",
  cost: cost(4),
  domains: ["body"],
  keywords: [],
  abilities: [activated([], channel(2, { exhausted: true, ifShort: draw(1) }))],
};

export const mobilize: CardInstance = {
  id: "mobilize",
  name: "Mobilize",
  text: "Channel 1 rune exhausted. If you can't, draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: [],
  abilities: [activated([], channel(1, { exhausted: true, ifShort: draw(1) }))],
};

export const stormclawUrsine: CardInstance = {
  id: "stormclaw-ursine",
  name: "Stormclaw Ursine",
  tags: ["Freljord"],
  text: "[Tank] When you play me, channel 1 rune exhausted.",
  type: "unit",
  cost: cost(7),
  might: 6,
  domains: ["body"],
  keywords: ["tank"],
  abilities: [{ kind: "triggered", trigger: played, effect: channel(1, { exhausted: true }) }],
};

export const qiyanaVictorious: CardInstance = {
  id: "qiyana-victorious",
  name: "Qiyana, Victorious",
  supertypes: ["champion"],
  tags: ["Qiyana", "Ixtal"],
  text: "[Deflect] When I conquer, draw 1 or channel 1 rune exhausted.",
  type: "unit",
  cost: cost(4, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      effect: draw(1),
      modes: [mode(draw(1)), mode(channel(1, { exhausted: true }))],
    },
  ],
};

export const confront: CardInstance = {
  id: "confront",
  name: "Confront",
  text: "[Action] Units you play this turn enter ready. Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: ["action"],
  abilities: [activated([], seq({ op: "unitsEnterReadyThisTurn" }, draw(1)), "action")],
};

export const spoilsOfWar: CardInstance = {
  id: "spoils-of-war",
  name: "Spoils of War",
  text: "[Reaction] If an enemy unit has died this turn, this costs [2] less. Draw 2.",
  type: "spell",
  cost: cost(4, "body", 1),
  domains: ["body"],
  keywords: ["reaction"],
  abilities: [
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "enemyDiedThisTurn" } },
    activated([], draw(2), "reaction"),
  ],
};

// ---------------------------------------------------------------------------
// Gear and auras.
// ---------------------------------------------------------------------------

export const heraldOfScales: CardInstance = {
  id: "herald-of-scales",
  name: "Herald of Scales",
  tags: ["Mount Targon"],
  text: "Your Dragons' Energy costs are reduced by [2], to a minimum of [1].",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [costAura({ affects: "friendly", match: { tag: "Dragon" }, reduce: { energy: 2 }, minimum: { energy: 1 } })],
};

export const piratesHaven: CardInstance = {
  id: "pirates-haven",
  name: "Pirate's Haven",
  text: "When you ready a friendly unit, give it +1 [M] this turn.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "readied", subject: "friendly" }, targetsSubject: true, effect: modifyMight(1, "thisTurn") },
  ],
};

export const dazzlingAurora: CardInstance = {
  id: "dazzling-aurora",
  name: "Dazzling Aurora",
  // Origins errata (2025-10-28): the unit is banished, then played from
  // Banishment (`revealUntilUnitPlay`).
  text: "At the end of your turn, reveal cards from the top of your Main Deck until you reveal a unit and banish it. Play it, ignoring its cost, and recycle the rest.",
  type: "gear",
  cost: cost(9, "body", 2),
  domains: ["body"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "phaseBegan", phase: "ending", subject: "controller" }, effect: { op: "revealUntilUnitPlay" } },
  ],
};
