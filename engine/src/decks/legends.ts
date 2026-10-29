/**
 * Legends that no built-in deck list uses. Like the Calm sets, they live in
 * the collection (`collection.ts`); `tests/legends.test.ts` fires every
 * ability here and records it in the ledger (`tests/collection-abilities.ts`).
 *
 * A Legend costs nothing and is never played (R107.4); its "Exhaust" is its
 * player's Legend status (R107.4.c). Champion Tags are its printed tags.
 */
import type { CardInstance, Cost } from "../state.js";
import { FREE } from "../cost.js";
import {
  activated,
  addEnergy,
  addPower,
  buff,
  channel,
  createToken,
  discard,
  draw,
  empower,
  exhaust,
  exhaustSelf,
  gainXP,
  grantKeywordFor,
  ifThen,
  modifyMight,
  moveUnit,
  onlyFor,
  passive,
  ready,
  readyRunes,
  recall,
  returnToHand,
  seq,
} from "../builders.js";

const energy = (amount: number): Cost => ({ energy: amount, power: {}, anyPower: 0 });
/** [A] pips — R163.2.b's power of any domain. */
const rainbow = (amount: number, energyToo = 0): Cost => ({ energy: energyToo, power: {}, anyPower: amount });

// ---------------------------------------------------------------------------
// Resources.
// ---------------------------------------------------------------------------

export const butcherOfTheSands: CardInstance = {
  id: "butcher-of-the-sands",
  name: "Butcher of the Sands",
  tags: ["Renekton"],
  text: "[Reaction] [A][A], Exhaust: [Add] [2]. Spend this Energy only to play units or activated abilities of units.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "body"],
  abilities: [
    activated([{ kind: "pay", cost: rainbow(2) }, exhaustSelf], addEnergy(2, onlyFor("unit", true)), "reaction"),
  ],
};

export const daughterOfTheVoid: CardInstance = {
  id: "daughter-of-the-void",
  name: "Daughter of the Void",
  tags: ["Kai'Sa"],
  text: "Exhaust: [Reaction] [Add] [A]. Use only to play spells.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "mind"],
  abilities: [activated([exhaustSelf], addPower("any", 1, onlyFor("spell")), "reaction")],
};

export const fireBelowTheMountain: CardInstance = {
  id: "fire-below-the-mountain",
  name: "Fire Below the Mountain",
  tags: ["Ornn"],
  text: "Exhaust: [Reaction] [Add] [A]. Use only to play gear or use gear abilities.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "mind"],
  abilities: [activated([exhaustSelf], addPower("any", 1, onlyFor("gear", true)), "reaction")],
};

export const handOfNoxus: CardInstance = {
  id: "hand-of-noxus",
  name: "Hand of Noxus",
  tags: ["Darius"],
  text: "Exhaust: [Reaction], [Legion] [Add] [1].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "order"],
  abilities: [
    // R812.2 — [Legion] gates the ability on another card played this turn.
    { ...activated([exhaustSelf], addEnergy(1), "reaction"), when: { kind: "legion" } },
  ],
};

export const darkChild: CardInstance = {
  id: "dark-child",
  name: "Dark Child",
  tags: ["Annie"],
  // Origins errata: "up to 2". `readyRunes` readies the most it can, unasked
  // (mechanic-survey.md, "Ready up to N runes").
  text: "At the end of your turn, ready up to 2 runes.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [
    // R317 — the Ending Phase is "the end of your turn".
    { kind: "triggered", trigger: { on: "phaseBegan", phase: "ending", subject: "controller" }, effect: readyRunes(2) },
  ],
};

export const relentlessStorm: CardInstance = {
  id: "relentless-storm",
  name: "Relentless Storm",
  tags: ["Volibear"],
  text: "When you play a [Mighty] unit, you may exhaust me to channel 1 rune exhausted.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "body"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit", mighty: true },
      optional: true,
      costs: [exhaustSelf],
      effect: channel(1, { exhausted: true }),
    },
  ],
};

// ---------------------------------------------------------------------------
// Cards.
// ---------------------------------------------------------------------------

export const gloriousExecutioner: CardInstance = {
  id: "glorious-executioner",
  name: "Glorious Executioner",
  tags: ["Draven"],
  text: "When you win a combat, draw 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [{ kind: "triggered", trigger: { on: "combatWon", subject: "controller" }, effect: draw(1) }],
};

export const ladyOfLuminosity: CardInstance = {
  id: "lady-of-luminosity",
  name: "Lady of Luminosity",
  tags: ["Lux"],
  text: "When you play a spell that costs [5] or more, draw 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "order"],
  abilities: [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly", minEnergy: 5 }, effect: draw(1) }],
};

export const looseCannon: CardInstance = {
  id: "loose-cannon",
  name: "Loose Cannon",
  tags: ["Jinx"],
  text: "At start of your Beginning Phase, draw 1 if you have one or fewer cards in your hand.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      // Asked as it resolves (R383.2.a), not as it triggers.
      effect: ifThen({ kind: "handSize", atMost: 1 }, draw(1)),
    },
  ],
};

export const mightOfDemacia: CardInstance = {
  id: "might-of-demacia",
  name: "Might of Demacia",
  tags: ["Garen"],
  text: "When you conquer, if you have 4+ units at that battlefield, draw 2.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" },
      effect: ifThen({ kind: "friendlyUnitsAtEvent", atLeast: 4 }, draw(2)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Units and tokens.
// ---------------------------------------------------------------------------

export const bashfulBloom: CardInstance = {
  id: "bashful-bloom",
  name: "Bashful Bloom",
  tags: ["Lillia"],
  text: "[4], Exhaust: Play a ready 3 [M] Sprite unit token with [Temporary]. This ability costs [1] less for each friendly unit with [Temporary].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "mind"],
  abilities: [
    activated(
      [{ kind: "pay", cost: energy(4), lessPerFriendly: "temporary" }, exhaustSelf],
      // The Sprite token is printed with [Temporary] (tokens.ts).
      createToken("sprite", 1, { ready: true }),
    ),
  ],
};

export const heraldOfTheArcane: CardInstance = {
  id: "herald-of-the-arcane",
  name: "Herald of the Arcane",
  tags: ["Viktor"],
  text: "[1], Exhaust: Play a 1 [M] Recruit unit token.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "order"],
  abilities: [activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], createToken("recruit"))],
};

export const bloodharborRipper: CardInstance = {
  id: "bloodharbor-ripper",
  name: "Bloodharbor Ripper",
  tags: ["Pyke"],
  text: "[1], Exhaust: Return a friendly unit at a battlefield to its owner's hand. Play a Gold gear token exhausted.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [
    {
      ...activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], seq(returnToHand(0), createToken("gold"))),
      targeting: { filters: [{ type: "unit", controller: "friendly", location: "battlefield" }] },
    },
  ],
};

export const mechanizedMenace: CardInstance = {
  id: "mechanized-menace",
  name: "Mechanized Menace",
  tags: ["Rumble"],
  text: "Your Mechs have [Shield].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "mind"],
  abilities: [passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "ability", op: "grantKeyword", keyword: "shield" })],
};

export const wujuMaster: CardInstance = {
  id: "wuju-master",
  name: "Wuju Master",
  tags: ["Master Yi"],
  text: "[Level 6][>] Your units have +1 [M]. [Level 11][>] Your units enter ready.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "body"],
  abilities: [
    // R824 — [Level N] reads its controller's XP.
    passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 6 }),
    { kind: "entryReplacement", ready: true, forFriendlyUnits: true, when: { kind: "hasXP", atLeast: 11 } },
  ],
};

// ---------------------------------------------------------------------------
// Keywords and Might.
// ---------------------------------------------------------------------------

export const bountyHunter: CardInstance = {
  id: "bounty-hunter",
  name: "Bounty Hunter",
  tags: ["Miss Fortune"],
  text: "Exhaust: Give a unit [Ganking] this turn.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "chaos"],
  abilities: [
    { ...activated([exhaustSelf], grantKeywordFor("ganking", "thisTurn")), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const eyeOfTwilight: CardInstance = {
  id: "eye-of-twilight",
  name: "Eye of Twilight",
  tags: ["Shen"],
  text: "[Action][>] Exhaust: Give a friendly unit [Tank] this turn.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "order"],
  abilities: [
    {
      ...activated([exhaustSelf], grantKeywordFor("tank", "thisTurn"), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

export const defenderOfTomorrow: CardInstance = {
  id: "defender-of-tomorrow",
  name: "Defender of Tomorrow",
  tags: ["Jayce"],
  text: "[Empower] [2][A][A] [1], Exhaust: Ready a gear. [Empowered][>] [1], Exhaust: Ready 2 gear.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "body"],
  abilities: [
    empower(rainbow(2, 2)),
    { ...activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], ready(0)), targeting: { filters: [{ type: "gear" }] } },
    {
      ...activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], seq(ready(0), ready(1))),
      when: { kind: "empowered" },
      targeting: { filters: [{ type: "gear" }, { type: "gear" }] },
    },
  ],
};

export const matriarchOfWar: CardInstance = {
  id: "matriarch-of-war",
  name: "Matriarch of War",
  tags: ["Ambessa"],
  text: "When you empower something else, empower me. Disempower me, [A], Exhaust: Ready a unit.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    { kind: "triggered", trigger: { on: "empowered", subject: "friendly", notSelf: true }, effect: { op: "empowerSelf" } },
    {
      ...activated([{ kind: "disempowerSelf" }, { kind: "pay", cost: rainbow(1) }, exhaustSelf], ready(0)),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const soulsReflection: CardInstance = {
  id: "souls-reflection",
  name: "Soul's Reflection",
  tags: ["Mel"],
  text: "When you empower something else, empower me. Disempower me, Exhaust: Give a unit at a battlefield -2 [M] this turn.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "chaos"],
  abilities: [
    { kind: "triggered", trigger: { on: "empowered", subject: "friendly", notSelf: true }, effect: { op: "empowerSelf" } },
    {
      ...activated([{ kind: "disempowerSelf" }, exhaustSelf], modifyMight(-2, "thisTurn")),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// XP.
// ---------------------------------------------------------------------------

export const keeperOfTheHammer: CardInstance = {
  id: "keeper-of-the-hammer",
  name: "Keeper of the Hammer",
  tags: ["Poppy"],
  text: "When you hold, gain 1 XP. Spend 3 XP, Exhaust: Draw 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "controller", method: "hold" }, effect: gainXP(1) },
    activated([{ kind: "spendXP", amount: 3 }, exhaustSelf], draw(1)),
  ],
};

export const voidreaver: CardInstance = {
  id: "voidreaver",
  name: "Voidreaver",
  tags: ["Kha'Zix"],
  text: "When you win a combat, gain 1 XP. Spend 1 XP, Exhaust: [Buff] a unit. Spend 2 XP, Exhaust: Move an exhausted friendly unit from a battlefield to its base.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "chaos"],
  abilities: [
    { kind: "triggered", trigger: { on: "combatWon", subject: "controller" }, effect: gainXP(1) },
    { ...activated([{ kind: "spendXP", amount: 1 }, exhaustSelf], buff(0)), targeting: { filters: [{ type: "unit" }] } },
    {
      ...activated([{ kind: "spendXP", amount: 2 }, exhaustSelf], moveUnit("base", 0)),
      targeting: { filters: [{ type: "unit", controller: "friendly", location: "battlefield", exhausted: true }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Legends that watch the game for a new kind of moment.
// ---------------------------------------------------------------------------

export const battleMistress: CardInstance = {
  id: "battle-mistress",
  name: "Battle Mistress",
  tags: ["Sivir"],
  text: "When you recycle a rune, you may exhaust me to play a Gold gear token exhausted. When one or more enemy units die, ready me.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "chaos"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "runeRecycled", subject: "friendly" },
      optional: true,
      costs: [exhaustSelf],
      effect: createToken("gold"),
    },
    // "One or more" is one readying however many die: readying a ready
    // Legend does nothing, so a trigger per death comes to the same thing.
    { kind: "triggered", trigger: { on: "permanentKilled", subject: "enemy" }, effect: { op: "readySelf" } },
  ],
};

export const bladeDancer: CardInstance = {
  id: "blade-dancer",
  name: "Blade Dancer",
  tags: ["Irelia"],
  text: "When you choose a friendly unit, you may exhaust me and pay [A] to ready it. When you conquer, you may pay [1] to ready me.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "chaos"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitChosen", subject: "friendly" },
      optional: true,
      costs: [exhaustSelf, { kind: "pay", cost: rainbow(1) }],
      targetsSubject: true,
      effect: ready(0),
    },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" },
      optional: true,
      costs: [{ kind: "pay", cost: energy(1) }],
      effect: { op: "readySelf" },
    },
  ],
};

export const grandDuelist: CardInstance = {
  id: "grand-duelist",
  name: "Grand Duelist",
  tags: ["Fiora"],
  text: "When one of your units becomes [Mighty], you may exhaust me to channel 1 rune exhausted.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "becameMighty", subject: "friendly" },
      optional: true,
      costs: [exhaustSelf],
      effect: channel(1, { exhausted: true }),
    },
  ],
};

export const curatorOfTheSands: CardInstance = {
  id: "curator-of-the-sands",
  name: "Curator of the Sands",
  tags: ["Nasus"],
  text: "When you play a unit, gear, or activated ability with Energy cost [7] or more, you may exhaust me to ready up to 2 runes.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "mind"],
  abilities: [
    // R383.4.a.4 — `unitPlayed` reports gear entering as well as units.
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", minEnergy: 7 },
      optional: true,
      costs: [exhaustSelf],
      effect: readyRunes(2),
    },
    {
      kind: "triggered",
      trigger: { on: "abilityPaid", subject: "friendly", minEnergy: 7 },
      optional: true,
      costs: [exhaustSelf],
      effect: readyRunes(2),
    },
  ],
};

export const masterOfShadows: CardInstance = {
  id: "master-of-shadows",
  name: "Master of Shadows",
  tags: ["Zed"],
  text: "When you banish a card you own, empower me. [Action][>] Disempower me, Exhaust: Discard 1, then draw 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [
    { kind: "triggered", trigger: { on: "banished", subject: "friendly" }, effect: { op: "empowerSelf" } },
    activated([{ kind: "disempowerSelf" }, exhaustSelf], seq(discard(1), draw(1)), "action"),
  ],
};

export const prodigalExplorer: CardInstance = {
  id: "prodigal-explorer",
  name: "Prodigal Explorer",
  tags: ["Ezreal"],
  text: "Exhaust: [Reaction] Draw 1. Use only if you've chosen enemy units and/or gear twice this turn with spells or unit abilities.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "chaos"],
  abilities: [{ ...activated([exhaustSelf], draw(1), "reaction"), when: { kind: "choseEnemiesTimes", atLeast: 2 } }],
};

export const virtuoso: CardInstance = {
  id: "virtuoso",
  name: "Virtuoso",
  tags: ["Jhin"],
  text: "When you play a spell, if you spent [4] or more, you may banish it. Then, if there are four spells banished with me, put each in its trash, channel 4 runes, and draw 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "mind"],
  abilities: [
    {
      // "If you spent [4] or more" is the Energy actually paid to play that
      // spell: R356's total cost, paid in R357.1, with its [Repeat] and
      // other additional costs in (R356.2) and its discounts out (R356.4). A
      // [2] spell repeated for [2] counts; a printed [4] played from Hidden
      // ("ignoring its base cost", R356.1.b) or made cheaper does not. The
      // same reading as Forgotten Library and Jhin, Meticulous Killer. The
      // spell is marked here and banished once it has resolved, in place of
      // going to the trash (see `leaveChain`).
      kind: "triggered",
      trigger: { on: "spellPlayed", subject: "friendly", minEnergySpent: 4 },
      optional: true,
      targetsSubject: true,
      effect: { op: "banishSpellWithSource", targetIndex: 0 },
    },
  ],
};

// ---------------------------------------------------------------------------
// Conquer and hold.
// ---------------------------------------------------------------------------

export const chemBaroness: CardInstance = {
  id: "chem-baroness",
  name: "Chem-Baroness",
  tags: ["Renata Glasc"],
  text: "When you or an ally hold, you may exhaust me to play a Gold gear token exhausted. While your score is within 3 points of the Victory Score, your Gold [Add] an additional [1].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "hold" },
      optional: true,
      costs: [exhaustSelf],
      effect: createToken("gold"),
    },
    passive(
      { target: "self" },
      { layer: "ability", op: "goldExtraEnergy", amount: 1, when: { kind: "nearVictory", who: "you", within: 3 } },
    ),
  ],
};

export const greenFather: CardInstance = {
  id: "green-father",
  name: "Green Father",
  tags: ["Ivern"],
  text: "When you conquer or hold, you may exhaust me to replace that battlefield with a Brush battlefield token.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller" },
      optional: true,
      costs: [exhaustSelf],
      effect: { op: "replaceWithBrush" },
    },
  ],
};

export const piltoverEnforcer: CardInstance = {
  id: "piltover-enforcer",
  name: "Piltover Enforcer",
  tags: ["Vi"],
  text: "When you conquer, if you assigned 3 or more excess damage, you may exhaust me to ready a unit.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" },
      requires: { kind: "excessDamageAtEvent", atLeast: 3 },
      optional: true,
      costs: [exhaustSelf],
      targeting: { filters: [{ type: "unit" }] },
      effect: ready(0),
    },
  ],
};

export const voidBurrower: CardInstance = {
  id: "void-burrower",
  name: "Void Burrower",
  tags: ["Rek'Sai"],
  text: "When you conquer, you may exhaust me to reveal the top 2 cards of your Main Deck. You may banish one, then play it. Recycle the rest.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "order"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" },
      optional: true,
      costs: [exhaustSelf],
      // R419.3.b — played as normal, costs included: a one-card permission
      // to play it from banishment, used with the next action (see layers.ts).
      effect: { op: "revealBanishPlay", count: 2 },
    },
  ],
};

export const theBoss: CardInstance = {
  id: "the-boss",
  name: "The Boss",
  tags: ["Sett"],
  text: "If a buffed unit you control would die, you may pay [A], exhaust me, and spend its buff to heal it, exhaust it, and recall it instead. When you conquer, ready me.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    {
      // R369 — a replacement, not a trigger. Text as erratad 2025-10-21,
      // which added the heal.
      kind: "replacement",
      on: "dies",
      scope: { target: "friendlyUnits" },
      buffedOnly: true,
      legendCost: rainbow(1),
      instead: seq({ op: "removeBuff", targetIndex: 0 }, { op: "heal", targetIndex: 0 }, exhaust(0), recall(0)),
    },
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" }, effect: { op: "readySelf" } },
  ],
};

// ---------------------------------------------------------------------------
// Equipment and Sand Soldiers.
// ---------------------------------------------------------------------------

export const purifier: CardInstance = {
  id: "purifier",
  name: "Purifier",
  tags: ["Lucian"],
  text: "Your Equipment each give [Assault].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "body"],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "equipmentGrants", keyword: "assault" })],
};

export const grandmasterAtArms: CardInstance = {
  id: "grandmaster-at-arms",
  name: "Grandmaster at Arms",
  tags: ["Jax"],
  text: "[1], Exhaust: Attach a detached Equipment you control to a unit you control. Exhaust: Attach an attached Equipment you control to a unit you control.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "body"],
  abilities: [
    {
      ...activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], { op: "attachGear", gearIndex: 0, unitIndex: 1 }),
      targeting: {
        filters: [
          { type: "gear", controller: "friendly", tag: "Equipment", attached: false },
          { type: "unit", controller: "friendly" },
        ],
      },
    },
    {
      ...activated([exhaustSelf], { op: "attachGear", gearIndex: 0, unitIndex: 1 }),
      targeting: {
        filters: [
          { type: "gear", controller: "friendly", tag: "Equipment", attached: true },
          { type: "unit", controller: "friendly" },
        ],
      },
    },
  ],
};

export const emperorOfTheSands: CardInstance = {
  id: "emperor-of-the-sands",
  name: "Emperor of the Sands",
  tags: ["Azir"],
  text: "Your Sand Soldiers have [Weaponmaster]. [1], Exhaust: Play a 2 [M] Sand Soldier unit token to your base. Use only if you've played an Equipment this turn.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "order"],
  abilities: [
    passive({ target: "friendlyUnits", name: "Sand Soldier" }, { layer: "ability", op: "grantKeyword", keyword: "weaponmaster" }),
    {
      ...activated([{ kind: "pay", cost: energy(1) }, exhaustSelf], createToken("sandSoldier", 1, { to: "base" })),
      when: { kind: "playedEquipmentThisTurn" },
    },
  ],
};
