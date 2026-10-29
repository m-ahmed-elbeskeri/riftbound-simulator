/**
 * Calm cards from Origins (OGN, and its starter decks OGS) that no built-in
 * deck list uses. They live in the collection (`collection.ts`), not in a deck: `tests/calm-ogn.test.ts`
 * builds the board each one needs, and `coverage.test.ts` holds every ability
 * here to being exercised by it.
 *
 * Printed text is beside each card. Rules are cited where the reading is not
 * the obvious one.
 */
import { FREE } from "../cost.js";
import {
  anthemKeyword,
  buff,
  entersReady,
  ifThen,
  kill,
  moveUnit,
  onSource,
  passive,
  returnToHand,
  activated,
  additionalCost,
  atBattlefield,
  channel,
  counterSpell,
  dealMightDamage,
  doubleMight,
  draw,
  exhaustSelf,
  grantKeywordFor,
  modifyMight,
  nearVictory,
  paidAdditionalCost,
  ready,
  scorePoint,
  seq,
  stun,
  ifYouDo,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});


export const clockworkKeeper: CardInstance = {
  id: "clockwork-keeper",
  name: "Clockwork Keeper",
  tags: ["Shurima"],
  // Origins errata: the draw is a "when you play me" trigger that checks the
  // payment, which is how it was already built.
  text: "You may pay [Calm] as an additional cost to play me. When you play me, if you paid the additional cost, draw 1.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R356.2.b — "you may pay" makes it an optional additional cost; a unit
    // records the payment on its permanent, which the play trigger reads.
    additionalCost(cost(0, "calm", 1)),
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: paidAdditionalCost,
      effect: draw(1),
    },
  ],
};

export const findYourCenter: CardInstance = {
  id: "find-your-center",
  name: "Find Your Center",
  text: "[Action] If an opponent's score is within 3 points of the Victory Score, this costs [2] less. Draw 1 and channel 1 rune exhausted.",
  type: "spell",
  cost: cost(3),
  domains: ["calm"],
  keywords: ["action"],
  abilities: [
    // R356.4 — a discount on its own cost, gated the way Noxus Hopeful's
    // [Legion] is, but on the opponent's score.
    { kind: "costModifier", reduce: { energy: 2 }, when: nearVictory("anyOpponent", 3) },
    activated([], seq(draw(1), channel(1, { exhausted: true })), "action"),
  ],
};

export const playfulPhantom: CardInstance = {
  id: "playful-phantom",
  name: "Playful Phantom",
  tags: ["Spirit", "Shadow Isles"],
  text: "",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [],
};

export const runePrison: CardInstance = {
  id: "rune-prison",
  name: "Rune Prison",
  text: "[Action] Stun a unit.",
  type: "spell",
  cost: cost(2, "calm", 1),
  domains: ["calm"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: stun(0),
    },
  ],
};

export const solariShieldbearer: CardInstance = {
  id: "solari-shieldbearer",
  name: "Solari Shieldbearer",
  tags: ["Mount Targon"],
  text: "When you play me, stun a unit.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit" }] },
      effect: stun(0),
    },
  ],
};

export const stalwartPoro: CardInstance = {
  id: "stalwart-poro",
  name: "Stalwart Poro",
  tags: ["Poro"],
  text: "[Shield] (+1 [M] while I'm a defender.)",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [],
};

export const sunlitGuardian: CardInstance = {
  id: "sunlit-guardian",
  name: "Sunlit Guardian",
  tags: ["Shurima"],
  text: "[Shield] [Tank]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: ["shield", "tank"],
  abilities: [],
};

export const windWall: CardInstance = {
  id: "wind-wall",
  name: "Wind Wall",
  text: "[Reaction] Counter a spell.",
  type: "spell",
  cost: cost(3, "calm", 2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "spellOnChain" }] },
      effect: counterSpell(0),
    },
  ],
};

export const taricProtector: CardInstance = {
  id: "taric-protector",
  name: "Taric, Protector",
  supertypes: ["champion"],
  tags: ["Taric", "Mount Targon"],
  text: "[Shield] [Tank] Other friendly units here have [Shield].",
  type: "unit",
  cost: cost(4, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: ["shield", "tank"],
  abilities: [anthemKeyword("shield", true)],
};

export const tastyFaefolk: CardInstance = {
  id: "tasty-faefolk",
  name: "Tasty Faefolk",
  tags: ["Fae", "Bandle City"],
  text: "[Accelerate] [Deathknell] — Channel 2 runes exhausted and draw 1.",
  type: "unit",
  cost: cost(7),
  might: 6,
  domains: ["calm"],
  keywords: ["accelerate"],
  abilities: [
    {
      kind: "triggered",
      // [Deathknell] — "when I die, get the effect".
      trigger: { on: "permanentKilled", subject: "self" },
      effect: seq(channel(2, { exhausted: true }), draw(1)),
    },
  ],
};

export const ahriAlluring: CardInstance = {
  id: "ahri-alluring",
  name: "Ahri, Alluring",
  supertypes: ["champion"],
  tags: ["Ahri", "Ionia"],
  text: "When I hold, you score 1 point.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      effect: scorePoint(1),
    },
  ],
};

export const whiteflameProtector: CardInstance = {
  id: "whiteflame-protector",
  name: "Whiteflame Protector",
  tags: ["Dragon", "Mount Targon"],
  text: "When you play me, give a unit +8 [M] this turn.",
  type: "unit",
  cost: cost(8, "calm", 2),
  might: 8,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit" }] },
      effect: modifyMight(8, "thisTurn"),
    },
  ],
};

export const yasuoRemorseful: CardInstance = {
  id: "yasuo-remorseful",
  name: "Yasuo, Remorseful",
  supertypes: ["champion"],
  tags: ["Yasuo", "Ionia"],
  text: "When I attack, deal damage equal to my Might to an enemy unit here.",
  type: "unit",
  cost: cost(6, "calm", 2),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R464.2.c — a unit "attacks" when it is designated an attacker.
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: dealMightDamage("source", 0),
    },
  ],
};

export const caitlynPatrolling: CardInstance = {
  id: "caitlyn-patrolling",
  name: "Caitlyn, Patrolling",
  supertypes: ["champion"],
  tags: ["Caitlyn", "Piltover"],
  // "I must be assigned combat damage last" is [Backline]'s rule (R810), so
  // she has the keyword rather than a bespoke ability.
  text: "I must be assigned combat damage last. [Exhaust]: Deal damage equal to my Might to a unit at a battlefield. Use this ability only while I'm at a battlefield.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 3,
  domains: ["calm"],
  keywords: ["backline"],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [exhaustSelf],
      when: atBattlefield,
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: dealMightDamage("source", 0),
    },
  ],
};

export const lastStand: CardInstance = {
  id: "last-stand",
  name: "Last Stand",
  text: "[Action] Double a friendly unit's Might this turn. Give it [Temporary].",
  type: "spell",
  cost: cost(3, "calm", 1),
  domains: ["calm"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      // [Temporary] has no "this turn": R816.1.b kills it at its controller's
      // next Beginning Phase, so the keyword stays until then.
      effect: seq(doubleMight("thisTurn", 0), grantKeywordFor("temporary", "permanent", undefined, 0)),
    },
  ],
};

export const lastBreath: CardInstance = {
  id: "last-breath",
  name: "Last Breath",
  supertypes: ["signature"],
  tags: ["Yasuo"],
  text: "[Action] Ready a friendly unit. It deals damage equal to its Might to an enemy unit at a battlefield.",
  type: "spell",
  // The card data gives a two-domain card's Power as a count only. Two pips
  // on a Calm/Chaos card are read as one of each; see the survey.
  cost: { energy: 3, power: { calm: 1, chaos: 1 }, anyPower: 0 },
  domains: ["calm", "chaos"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "unit", controller: "enemy", location: "battlefield" },
        ],
      },
      effect: seq(ready(0), dealMightDamage(0, 1)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Cards that needed a little more of the engine: buffed/stunned/alone
// conditions, "when you stun" and "when a friendly unit attacks alone"
// triggers, a floor on Might decreases, and moves to another unit's place.
// ---------------------------------------------------------------------------

export const wizenedElder: CardInstance = {
  id: "wizened-elder",
  name: "Wizened Elder",
  tags: ["Ionia"],
  text: "While I'm buffed, I have an additional +1 [M].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["calm"],
  keywords: [],
  // "Additional": the buff's own +1 (R426) still applies; this is one more.
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "buffed" })],
};

export const wielderOfWater: CardInstance = {
  id: "wielder-of-water",
  name: "Wielder of Water",
  tags: ["Ionia"],
  text: "While I'm attacking or defending alone, I have +2 [M].",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "inCombatAlone" })],
};

export const poroHerder: CardInstance = {
  id: "poro-herder",
  name: "Poro Herder",
  tags: ["Freljord"],
  text: "When you play me, if you control a Poro, buff me and draw 1.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.2.a.1 — the "if" right after the condition gates the trigger.
      requires: { kind: "controlsOtherUnits", atLeast: 1, tag: "Poro" },
      targetsSource: true,
      effect: seq(buff(0), draw(1)),
    },
  ],
};

export const eclipseHerald: CardInstance = {
  id: "eclipse-herald",
  name: "Eclipse Herald",
  tags: ["Bird", "Mount Targon"],
  text: "When you stun an enemy unit, ready me and give me +1 [M] this turn.",
  type: "unit",
  cost: cost(7, "calm", 1),
  might: 7,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "stunned", subject: "enemy" },
      targetsSource: true,
      effect: seq(ready(0), modifyMight(1, "thisTurn", {}, 0)),
    },
  ],
};

export const radiantDawn: CardInstance = {
  id: "radiant-dawn",
  name: "Radiant Dawn",
  tags: ["Leona"],
  text: "When you stun one or more enemy units, buff a friendly unit.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "order"],
  abilities: [
    {
      kind: "triggered",
      // "One or more": one trigger per stun here, the same thing whenever a
      // single unit is stunned, which is every stun in the pool. See survey.
      trigger: { on: "stunned", subject: "enemy" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
  ],
};

export const solariShrine: CardInstance = {
  id: "solari-shrine",
  name: "Solari Shrine",
  text: "When you kill a stunned enemy unit, you may exhaust this to draw 1.",
  type: "gear",
  cost: cost(3),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // "You kill" is read as any stunned enemy unit dying. See survey.
      trigger: { on: "permanentKilled", subject: "enemy", stunned: true },
      optional: true,
      costs: [exhaustSelf],
      effect: draw(1),
    },
  ],
};

export const maskOfForesight: CardInstance = {
  id: "mask-of-foresight",
  name: "Mask of Foresight",
  text: "When a friendly unit attacks or defends alone, give it +1 [M] this turn.",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "friendly", alone: true },
      targetsSubject: true,
      effect: modifyMight(1, "thisTurn"),
    },
  ],
};

export const nineTailedFox: CardInstance = {
  id: "nine-tailed-fox",
  name: "Nine-Tailed Fox",
  tags: ["Ahri"],
  text: "When an enemy unit attacks a battlefield you control, give it -1 [M] this turn, to a minimum of 1 [M].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "mind"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "enemy", designation: "attacker", atControlled: true },
      targetsSubject: true,
      effect: modifyMight(-1, "thisTurn", { min: 1 }),
    },
  ],
};

export const spiritsRefuge: CardInstance = {
  id: "spirits-refuge",
  name: "Spirit's Refuge",
  text: "When you play this, buff a friendly unit. Friendly buffed units have [Deflect] if they didn't already.",
  type: "gear",
  cost: cost(2, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
    // "If they didn't already": this grants [Deflect], it doesn't add more.
    passive({ target: "friendlyUnits" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" }, { when: "buffed" }),
  ],
};

export const leonaZealot: CardInstance = {
  id: "leona-zealot",
  name: "Leona, Zealot",
  supertypes: ["champion"],
  tags: ["Leona", "Mount Targon"],
  text: "If an opponent's score is within 3 points of the Victory Score, I enter ready. Stunned enemy units here have -8 [M], to a minimum of 1 [M].",
  type: "unit",
  cost: cost(6, "calm", 1),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    entersReady(nearVictory("anyOpponent", 3)),
    passive({ target: "enemyUnits", here: true }, { layer: "arithmetic", op: "addMight", amount: -8, floor: 1 }, { when: "stunned" }),
  ],
};

export const blitzcrankImpassive: CardInstance = {
  id: "blitzcrank-impassive",
  name: "Blitzcrank, Impassive",
  supertypes: ["champion"],
  tags: ["Mech", "Blitzcrank", "Zaun"],
  text: "[Tank] When you play me to a battlefield, you may move an enemy unit to here. When I hold, return me to my owner's hand.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: ["tank"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: atBattlefield,
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "enemy", awayFromSource: true }] },
      effect: moveUnit("sourceLocation"),
    },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      targetsSource: true,
      effect: returnToHand(0),
    },
  ],
};

export const adaptatron: CardInstance = {
  id: "adaptatron",
  name: "Adaptatron",
  tags: ["Mech", "Piltover"],
  text: "When I conquer, you may kill a gear. If you do, buff me.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      targeting: { filters: [{ type: "gear" }] },
      // R359.3.e.14.b — "if you do": only a gear that was actually killed.
      effect: ifYouDo(kill(0), onSource(buff(0))),
    },
  ],
};

export const blindMonk: CardInstance = {
  id: "blind-monk",
  name: "Blind Monk",
  tags: ["Lee Sin"],
  text: "[1], [Exhaust]: Buff a friendly unit.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "body"],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [{ kind: "pay", cost: { energy: 1, power: {}, anyPower: 0 } }, exhaustSelf],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
  ],
};

export const unforgiven: CardInstance = {
  id: "unforgiven",
  name: "Unforgiven",
  tags: ["Yasuo"],
  text: "[2], [Exhaust]: Move a friendly unit to or from its base.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "chaos"],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [{ kind: "pay", cost: { energy: 2, power: {}, anyPower: 0 } }, exhaustSelf],
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "location", notLocationOf: 0, toOrFromBaseOf: 0 },
        ],
      },
      effect: { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1, viaBase: true },
    },
  ],
};

export const meditation: CardInstance = {
  id: "meditation",
  name: "Meditation",
  text: "[Reaction] As an additional cost to play this, you may exhaust a friendly unit. If you do, draw 2. Otherwise, draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    additionalCost({ kind: "chosen", does: "exhaust", from: { type: "unit", controller: "friendly" }, count: 1 }),
    activated([], ifThen(paidAdditionalCost, draw(2), draw(1)), "reaction"),
  ],
};

export const zenithBlade: CardInstance = {
  id: "zenith-blade",
  name: "Zenith Blade",
  supertypes: ["signature"],
  tags: ["Leona"],
  text: "[Action] Stun an enemy unit at a battlefield. You may move a friendly unit to that enemy unit's battlefield.",
  type: "spell",
  cost: { energy: 3, power: { calm: 1, order: 1 }, anyPower: 0 },
  domains: ["calm", "order"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: {
        filters: [
          { type: "unit", controller: "enemy", location: "battlefield" },
          { type: "unit", controller: "friendly", optional: true },
        ],
      },
      effect: seq(stun(0), { op: "moveUnit", targetIndex: 1, to: "unitLocation", atTargetIndex: 0 }),
    },
  ],
};

// ---------------------------------------------------------------------------
// Buffs that stack or are worth more, restrictions, and an opponent's choice.
// ---------------------------------------------------------------------------

export const standUnited: CardInstance = {
  id: "stand-united",
  name: "Stand United",
  text: "[Hidden] [Action] Buff a friendly unit. Buffs give an additional +1 [M] to friendly units this turn.",
  type: "spell",
  cost: cost(3),
  domains: ["calm"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      // The bonus is the player's, this turn: every buff on their units,
      // including ones given later this turn, is worth +2.
      effect: seq(buff(0), { op: "buffBonus", amount: 1, duration: "thisTurn" }),
    },
  ],
};

export const leeSinAscetic: CardInstance = {
  id: "lee-sin-ascetic",
  name: "Lee Sin, Ascetic",
  supertypes: ["champion"],
  tags: ["Lee Sin", "Ionia"],
  text: "[Shield] [Exhaust]: Buff me. I can have any number of buffs.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [
    activated([exhaustSelf], onSource(buff(0))),
    // Overrides R426.1.b's one-buff limit for this unit (see `extraBuffs`).
    passive({ target: "self" }, { layer: "ability", op: "unlimitedBuffs" }),
  ],
};

export const mageseekerWarden: CardInstance = {
  id: "mageseeker-warden",
  name: "Mageseeker Warden",
  tags: ["Demacia"],
  text: "While I'm at a battlefield, opponents can only play units to their base. While I'm at a battlefield, spells and abilities can't ready enemy units and gear.",
  type: "unit",
  cost: cost(6, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "restrictionAura",
      what: "play",
      affects: "enemy",
      match: { type: "unit" },
      exceptToBase: true,
      when: atBattlefield,
    },
    // R415 — the game's own readying (Awaken, R315.1) is untouched; only a
    // spell or ability is refused. Enemy units only: gear in the pool has
    // no "ready" effects aimed at it.
    {
      kind: "passive",
      scope: { target: "enemyUnits" },
      sourceAt: "battlefield",
      modification: { layer: "ability", op: "restrict", restriction: { what: "beReadied", source: "effect" } },
    },
  ],
};

export const partyFavors: CardInstance = {
  id: "party-favors",
  name: "Party Favors",
  text: "Each other player chooses Cards or Runes. For each player that chooses Cards, you and that player each draw 1. For each player that chooses Runes, you and that player each channel 1 rune exhausted.",
  type: "spell",
  cost: cost(3),
  domains: ["calm"],
  keywords: [],
  abilities: [
    activated(
      [],
      {
        op: "eachOpponentChooses",
        options: [
          { name: "Cards", effect: seq(draw(1), draw(1, 0)) },
          { name: "Runes", effect: seq(channel(1, { exhausted: true }), { op: "channel", count: 1, exhausted: true, targetIndex: 0 }) },
        ],
      },
    ),
  ],
};

// ---------------------------------------------------------------------------
// Looking, killing within a total, moving to fight, and taking a spell.
// ---------------------------------------------------------------------------

export const reinforce: CardInstance = {
  id: "reinforce",
  name: "Reinforce",
  text: "Look at the top 5 cards of your Main Deck. You may banish a unit from among them, then play it, reducing its cost by [5]. Recycle the remaining cards.",
  type: "spell",
  cost: cost(5),
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R419.3.b — played as normal, so through a one-card permission used by
    // the next action (see Void Burrower in legends.ts). "Look at", not
    // reveal: seen by its controller only (`look`), so an "as I'm revealed"
    // (Undertitan) does not fire; Nocturne, Horrifying watches both.
    activated([], { op: "revealBanishPlay", count: 5, onlyType: "unit", reduceEnergy: 5, look: true }),
  ],
};

export const foxFire: CardInstance = {
  id: "fox-fire",
  name: "Fox-Fire",
  supertypes: ["signature"],
  tags: ["Ahri"],
  text: "[Hidden] [Action] Kill any number of units at a battlefield with total Might 4 or less.",
  type: "spell",
  cost: cost(3),
  domains: ["calm", "mind"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "battlefield" }] },
      effect: { op: "killUnitsWithin", battlefieldIndex: 0, maxMight: 4 },
    },
  ],
};

export const dragonsRage: CardInstance = {
  id: "dragons-rage",
  name: "Dragon's Rage",
  supertypes: ["signature"],
  tags: ["Lee Sin"],
  text: "Move an enemy unit. Then do this: Choose another enemy unit at its destination. They deal damage equal to their Mights to each other.",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 4, power: {}, anyPower: 1 },
  domains: ["calm", "body"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      // Erratad: "Then do this: Choose another enemy unit at its
      // destination", so the second unit is chosen after the move.
      targeting: {
        filters: [
          { type: "unit", controller: "enemy" },
          // R446.1, R355.16 — where it already stands is no destination.
          { type: "location", notLocationOf: 0 },
        ],
      },
      effect: seq({ op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 }, { op: "chooseThenTrade", anchorIndex: 0 }),
    },
  ],
};

export const mysticReversal: CardInstance = {
  id: "mystic-reversal",
  name: "Mystic Reversal",
  text: "[Reaction] Gain control of a spell. You may make new choices for it.",
  type: "spell",
  cost: cost(4, "calm", 3),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "spellOnChain" }] },
      effect: { op: "takeControlOfSpell", targetIndex: 0 },
    },
  ],
};

// ---------------------------------------------------------------------------
// The Origins starter decks (OGS).
// ---------------------------------------------------------------------------

export const zephyrSage: CardInstance = {
  id: "zephyr-sage",
  name: "Zephyr Sage",
  tags: ["Ionia", "Bird"],
  text: "[Shield]",
  type: "unit",
  cost: cost(6, "calm", 1),
  might: 6,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [],
};

export const yiMeditative: CardInstance = {
  id: "yi-meditative",
  name: "Yi, Meditative",
  supertypes: ["champion"],
  tags: ["Master Yi", "Ionia"],
  text: "While you have 8+ runes, I have +4 [M].",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 4 }, { when: "runesAtLeast", amount: 8 })],
};

export const highlander: CardInstance = {
  id: "highlander",
  name: "Highlander",
  supertypes: ["signature"],
  tags: ["Master Yi"],
  text: "[Reaction] Choose a friendly unit. The next time it would die this turn, heal it, exhaust it, and recall it instead.",
  type: "spell",
  cost: cost(4),
  domains: ["calm", "body"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      // R369 — a replacement granted to the unit for the turn. Text as
      // erratad 2025-10-21, which added the heal.
      effect: {
        op: "grantDeathShield",
        targetIndex: 0,
        instead: seq({ op: "heal", targetIndex: 0 }, { op: "exhaust", targetIndex: 0 }, { op: "recall", targetIndex: 0 }),
      },
    },
  ],
};
