/**
 * Calm cards from Unleashed (UNL) that no built-in deck list uses. Like the
 * Origins file, they live in the collection (`collection.ts`);
 * `tests/calm-unl.test.ts` fires every ability here and records it in the
 * ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  additionalCost,
  addEnergy,
  addPower,
  attachSelf,
  buff,
  counterSpell,
  createToken,
  draw,
  entersReady,
  exhaust,
  exhaustSelf,
  grantKeywordFor,
  gainXP,
  ifThen,
  modifyMight,
  moveUnit,
  onSource,
  passive,
  repeat,
  restrict,
  seq,
  stun,
} from "../builders.js";
import type { Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

// ---------------------------------------------------------------------------
// Keywords, and XP.
// ---------------------------------------------------------------------------

export const mutatedMouser: CardInstance = {
  id: "mutated-mouser",
  name: "Mutated Mouser",
  tags: ["Cat", "Bilgewater"],
  text: "[Shield 2] [Tank]",
  type: "unit",
  cost: cost(2),
  might: 1,
  shield: 2,
  domains: ["calm"],
  keywords: ["shield", "tank"],
  abilities: [],
};

export const combatExperience: CardInstance = {
  id: "combat-experience",
  name: "Combat Experience",
  text: "[Reaction] Give a unit +1 [M] this turn. [Level 6][>] Give it +3 [M] this turn instead.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // R824 — [Level 6] reads its controller's XP as it resolves.
      effect: ifThen({ kind: "hasXP", atLeast: 6 }, modifyMight(3, "thisTurn"), modifyMight(1, "thisTurn")),
    },
  ],
};

export const heraldOfSpring: CardInstance = {
  id: "herald-of-spring",
  name: "Herald of Spring",
  tags: ["Ionia"],
  text: "[Hunt] When you play me, gain 2 XP.",
  type: "unit",
  cost: cost(4, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: ["hunt"],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: gainXP(2) }],
};

export const mosstomper: CardInstance = {
  id: "mosstomper",
  name: "Mosstomper",
  tags: ["Dog", "Ixtal"],
  text: "[Hunt 2] [Level 3][>] I have +1 [M] and [Deflect].",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 3,
  hunt: 2,
  domains: ["calm"],
  keywords: ["hunt"],
  abilities: [
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 3 }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" }, { when: "xpAtLeast", amount: 3 }),
  ],
};

export const wujuApprentice: CardInstance = {
  id: "wuju-apprentice",
  name: "Wuju Apprentice",
  tags: ["Ionia"],
  text: "[Hunt] [Level 6][>] When you play me, draw 1.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: ["hunt"],
  abilities: [
    // R824.1.b — the level gates whether the ability exists at all, so it is
    // part of the trigger's condition rather than a check on resolution.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, requires: { kind: "hasXP", atLeast: 6 }, effect: draw(1) },
  ],
};

// ---------------------------------------------------------------------------
// Tokens.
// ---------------------------------------------------------------------------

export const friskyHunter: CardInstance = {
  id: "frisky-hunter",
  name: "Frisky Hunter",
  tags: ["Cat", "Zaun"],
  text: "When you play me, play a 1 [M] Bird unit token with [Deflect] here.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: createToken("bird", 1, { to: "sourceLocation" }) }],
};

export const trevorSnoozebottom: CardInstance = {
  id: "trevor-snoozebottom",
  name: "Trevor Snoozebottom",
  tags: ["Yordle", "Ionia"],
  text: "[Shield] When I hold, play a ready 3 [M] Sprite unit token with [Temporary] here.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      effect: createToken("sprite", 1, { ready: true, to: "sourceLocation" }),
    },
  ],
};

export const enthusiasticPromoter: CardInstance = {
  id: "enthusiastic-promoter",
  name: "Enthusiastic Promoter",
  tags: ["Yordle", "Bandle City"],
  text: "[Backline] When I hold, [Buff] all units here.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["calm"],
  keywords: ["backline"],
  abilities: [
    // "All units" — both sides'.
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: { op: "eachUnitHere", effect: buff(0) } },
  ],
};

export const lilliaProtectorOfDreams: CardInstance = {
  id: "lillia-protector-of-dreams",
  name: "Lillia, Protector of Dreams",
  supertypes: ["champion"],
  tags: ["Fae", "Lillia", "Ionia"],
  text: "When you play a token unit, give me +1 [M] this turn. Your token units have [Tank].",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit", token: true }, effect: onSource(modifyMight(1, "thisTurn")) },
    passive({ target: "friendlyUnits", token: true }, { layer: "ability", op: "grantKeyword", keyword: "tank" }),
  ],
};

// ---------------------------------------------------------------------------
// Protection and auras.
// ---------------------------------------------------------------------------

export const allayEagerAdmirer: CardInstance = {
  id: "allay-eager-admirer",
  name: "Allay, Eager Admirer",
  tags: ["Yordle", "Bandle City"],
  text: "[Deflect] While I'm at a battlefield, your other units here have [Deflect].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [
    {
      kind: "passive",
      scope: { target: "otherFriendlyUnits", here: true },
      sourceAt: "battlefield",
      modification: { layer: "ability", op: "grantKeyword", keyword: "deflect" },
    },
  ],
};

export const alphaWildclaw: CardInstance = {
  id: "alpha-wildclaw",
  name: "Alpha Wildclaw",
  tags: ["Cat", "Freljord"],
  text: "[Tank] Your units here with less Might than me can't be chosen by enemy spells and abilities.",
  type: "unit",
  cost: cost(6, "calm", 2),
  might: 7,
  domains: ["calm"],
  keywords: ["tank"],
  abilities: [restrict({ what: "beChosen", by: "enemy" }, { target: "friendlyUnits", here: true, weakerThanSource: true })],
};

export const monch: CardInstance = {
  id: "monch",
  name: "Monch",
  tags: ["Bandle City"],
  text: "If an opponent controls a stunned unit, I cost [2] less and enter ready.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "opponentControlsStunned" } },
    entersReady({ kind: "opponentControlsStunned" }),
  ],
};

export const soulSword: CardInstance = {
  id: "soul-sword",
  name: "Soul Sword",
  tags: ["Equipment"],
  text: "[Equip] [Calm] (+1 [M]) [Level 3][>] I have an additional +1 [M].",
  type: "gear",
  cost: cost(1),
  domains: ["calm"],
  keywords: [],
  attachment: {
    mightBonus: 1,
    // R434.1.c — appended to the unit's text, so "I" is the unit.
    abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 3 })],
  },
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [{ kind: "pay", cost: cost(0, "calm", 1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: attachSelf(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const liltingLullaby: CardInstance = {
  id: "lilting-lullaby",
  name: "Lilting Lullaby",
  supertypes: ["signature"],
  tags: ["Lillia"],
  text: "[Reaction] Counter a spell. Its controller can't play spells this turn.",
  type: "spell",
  // Two pips on a two-domain card: one of each (mechanic-survey.md).
  cost: { energy: 2, power: { calm: 1, mind: 1 }, anyPower: 0 },
  domains: ["calm", "mind"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "spellOnChain" }] },
      // The restriction first: its controller is read off the chain item,
      // which the counter then removes.
      effect: seq(
        { op: "restrictPlayer", restriction: { what: "play", match: { type: "spell" } }, duration: "thisTurn", targetIndex: 0, spellController: true },
        counterSpell(0),
      ),
    },
  ],
};

export const flurryOfFeathers: CardInstance = {
  id: "flurry-of-feathers",
  name: "Flurry of Feathers",
  text: "[Reaction] Choose one — Counter a spell. / Play four 1 [M] Bird unit tokens with [Deflect].",
  type: "spell",
  cost: cost(4, "calm", 2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      effect: counterSpell(0),
      modes: [
        { effect: counterSpell(0), targeting: { filters: [{ type: "spellOnChain" }] } },
        { effect: createToken("bird", 4) },
      ],
    },
  ],
};

export const skywardStrike: CardInstance = {
  id: "skyward-strike",
  name: "Skyward Strike",
  text: "Move an enemy unit. [Level 6][>] [Stun] an enemy unit.",
  type: "spell",
  cost: cost(2, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: moveUnit("base", 0),
      // "Move an enemy unit" as Mystic Shot's pair of modes: to its base, or
      // to a battlefield. The stun's unit is chosen with the rest (R355.5)
      // and is optional, because below [Level 6] the line does nothing.
      modes: [
        {
          effect: seq(moveUnit("base", 0), ifThen({ kind: "hasXP", atLeast: 6 }, stun(1))),
          targeting: {
            filters: [
              { type: "unit", controller: "enemy", location: "battlefield" },
              // A separate instruction: it may [Stun] the unit it moved.
              { type: "unit", controller: "enemy", optional: true, again: true },
            ],
          },
        },
        {
          effect: seq(
            { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
            ifThen({ kind: "hasXP", atLeast: 6 }, stun(2)),
          ),
          targeting: {
            filters: [
              { type: "unit", controller: "enemy" },
              // R446.1, R355.16 — the battlefield it already stands at is no destination.
              { type: "battlefield", notLocationOf: 0 },
              // A separate instruction: it may [Stun] the unit it moved.
              { type: "unit", controller: "enemy", optional: true, again: true },
            ],
          },
        },
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Looking, tags, and Ivern's garden.
// ---------------------------------------------------------------------------

const GARDEN = ["Bird", "Cat", "Dog", "Poro"];

export const doubleTrouble: CardInstance = {
  id: "double-trouble",
  name: "Double Trouble",
  text: "[Repeat] [2] Look at the top 3 cards of your Main Deck. You may reveal a unit from among them and draw it. Recycle the rest.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  abilities: [
    repeat({ energy: 2 }),
    activated([], { op: "lookAtTop", count: 3, keep: 1, optional: true, onlyType: "unit" }),
  ],
};

const nurture: Effect = {
  op: "lookAtTop",
  count: 3,
  keep: 1,
  optional: true,
  onlyType: "unit",
  thenIfTagged: { tags: GARDEN, effect: buff(0) },
};

export const ivernNurturer: CardInstance = {
  id: "ivern-nurturer",
  name: "Ivern, Nurturer",
  supertypes: ["champion"],
  tags: ["Ivern", "Ionia"],
  text: "When you play me or when I hold, look at the top 3 cards of your Main Deck. You may reveal a unit from among them and draw it. Recycle the rest. Then if you revealed a Bird, Cat, Dog, or Poro, do this: [Buff] a friendly unit.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // The unit to buff is chosen with the trigger (R355.5); whether it is
    // buffed waits on what was revealed.
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: nurture,
    },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: nurture,
    },
  ],
};

export const friendship: CardInstance = {
  id: "friendship",
  name: "Friendship",
  text: "[Reaction] Choose a unit. Give it +1 [M] this turn for each of the following tags among your units — Bird, Cat, Dog, and Poro.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: { op: "modifyMightPerTags", targetIndex: 0, tags: GARDEN, duration: "thisTurn" },
    },
  ],
};

export const daisy: CardInstance = {
  id: "daisy",
  name: "Daisy!",
  supertypes: ["signature"],
  tags: ["Ivern", "Ionia"],
  text: "I enter ready. Reduce my cost by [1] for each of the following tags among your units — Bird, Cat, Dog, and Poro. When I attack while your units have all 4 tags, [Stun] an enemy unit here.",
  type: "unit",
  // Two pips on a two-domain card: one of each (mechanic-survey.md).
  cost: { energy: 9, power: { calm: 1, order: 1 }, anyPower: 0 },
  might: 8,
  domains: ["calm", "order"],
  keywords: [],
  abilities: [
    entersReady(),
    { kind: "costModifier", reduce: { energy: 1 }, perTagAmong: GARDEN },
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      requires: { kind: "tagsAmongUnits", tags: GARDEN, atLeast: 4 },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: stun(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const forgottenSignpost: CardInstance = {
  id: "forgotten-signpost",
  name: "Forgotten Signpost",
  text: "[Action][>] Exhaust a unit you control, Exhaust: Move a different unit you control to the location of the unit you exhausted to pay for this ability.",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      // The unit exhausted as a cost is chosen as a target, ready, and is
      // exhausted as the ability resolves (mechanic-survey.md).
      kind: "activated",
      timing: "action",
      costs: [exhaustSelf],
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", ready: true },
          { type: "unit", controller: "friendly" },
        ],
      },
      effect: seq(exhaust(0), { op: "moveUnit", targetIndex: 1, to: "unitLocation", atTargetIndex: 0 }),
    },
  ],
};

export const honeyfruit: CardInstance = {
  id: "honeyfruit",
  name: "Honeyfruit",
  text: "This enters exhausted. [Reaction][>] Exhaust: [Add] [A]. [Level 6][>] [Reaction][>] Exhaust: [Add] [1][A].",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  abilities: [
    { kind: "entryReplacement", exhausted: true },
    activated([exhaustSelf], addPower("any", 1), "reaction"),
    { ...activated([exhaustSelf], seq(addEnergy(1), addPower("any", 1)), "reaction"), when: { kind: "hasXP", atLeast: 6 } },
  ],
};

// ---------------------------------------------------------------------------
// Units that enter ready, and Master Yi.
// ---------------------------------------------------------------------------

export const shadow: CardInstance = {
  id: "shadow",
  name: "Shadow",
  supertypes: ["signature"],
  tags: ["Vex", "Shadow Isles"],
  text: "If you play me to a battlefield, I enter ready. [Action][>] [1][A], Exhaust: [Stun] an enemy unit attacking here.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm", "chaos"],
  keywords: [],
  abilities: [
    entersReady({ kind: "enteringAtBattlefield" }),
    {
      kind: "activated",
      timing: "action",
      costs: [{ kind: "pay", cost: { energy: 1, power: {}, anyPower: 1 } }, exhaustSelf],
      targeting: { filters: [{ type: "unit", controller: "enemy", designation: "attacker", atSource: true }] },
      effect: stun(0),
    },
  ],
};

export const shadowWatcher: CardInstance = {
  id: "shadow-watcher",
  name: "Shadow Watcher",
  tags: ["Ionia"],
  text: "If a friendly unit died during your Beginning Phase this turn, I enter ready.",
  type: "unit",
  cost: cost(4, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [entersReady({ kind: "friendlyDiedInBeginningPhase" })],
};

export const masterYiUnstoppable: CardInstance = {
  id: "master-yi-unstoppable",
  name: "Master Yi, Unstoppable",
  supertypes: ["champion"],
  tags: ["Master Yi", "Ionia"],
  text: "[Level 3][>] I cost [2][Calm] less. [Level 6][>] I cost [4][Calm][Calm] less instead. [Level 11][>] I cost [6][Calm][Calm][Calm] less instead. [Level 16][>] I can't be chosen by enemy spells and abilities.",
  type: "unit",
  cost: cost(12, "calm", 3),
  might: 12,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // Each tier replaces the one before ("instead"), so they are bands.
    { kind: "costModifier", reduce: { energy: 2, power: { calm: 1 } }, when: { kind: "hasXP", atLeast: 3, below: 6 } },
    { kind: "costModifier", reduce: { energy: 4, power: { calm: 2 } }, when: { kind: "hasXP", atLeast: 6, below: 11 } },
    { kind: "costModifier", reduce: { energy: 6, power: { calm: 3 } }, when: { kind: "hasXP", atLeast: 11 } },
    restrict({ what: "beChosen", by: "enemy" }, { target: "self" }, { when: "xpAtLeast", amount: 16 }),
  ],
};

// ---------------------------------------------------------------------------
// Holding, stunning, and moving the enemy.
// ---------------------------------------------------------------------------

export const iascylla: CardInstance = {
  id: "iascylla",
  name: "Iascylla",
  tags: ["Bilgewater"],
  text: "When I hold, at the start of your next Main Phase, you may move an enemy unit to this battlefield.",
  type: "unit",
  cost: cost(7, "calm", 1),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      // "This battlefield" is read as wherever she stands when it fires.
      effect: { op: "delay", at: "nextMainPhase", effect: { op: "pullEnemyHere" } },
    },
  ],
};

export const namiHeadstrong: CardInstance = {
  id: "nami-headstrong",
  name: "Nami, Headstrong",
  supertypes: ["champion"],
  tags: ["Mount Targon", "Nami"],
  text: "You may pay [Calm] as an additional cost to play me. When you play me, if you paid the additional cost, [Stun] an enemy unit. When I hold, the next time you play a unit this turn, ready it and [Buff] it.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    additionalCost(cost(0, "calm", 1)),
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "paidAdditionalCost" },
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: stun(0),
    },
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: { op: "nextUnitPlayedBonus" } },
  ],
};

export const vexMocking: CardInstance = {
  id: "vex-mocking",
  name: "Vex, Mocking",
  supertypes: ["champion"],
  tags: ["Yordle", "Vex", "Shadow Isles"],
  text: "[Shield] [Tank] When you [Stun] an enemy unit at a battlefield, you may move me to that battlefield.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 5,
  domains: ["calm"],
  keywords: ["shield", "tank"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "stunned", subject: "enemy" },
      optional: true,
      targetsSubject: true,
      effect: { op: "moveSourceToUnit", targetIndex: 0 },
    },
  ],
};

export const yuumiMagicalCat: CardInstance = {
  id: "yuumi-magical-cat",
  name: "Yuumi, Magical Cat",
  supertypes: ["champion"],
  tags: ["Fae", "Cat", "Bandle City", "Yuumi"],
  text: "When I attack or defend, give one of your other units here +3 [M] and [Tank] this turn.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 1,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true, excludeSource: true }] },
      effect: seq(modifyMight(3, "thisTurn"), grantKeywordFor("tank", "thisTurn")),
    },
  ],
};

export const tricksyTentacles: CardInstance = {
  id: "tricksy-tentacles",
  name: "Tricksy Tentacles",
  text: "Move any number of enemy units with the same controller and a total Might of 8 or less to a single location.",
  type: "spell",
  cost: cost(4, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "location" }] },
      effect: { op: "moveUnitsWithin", locationIndex: 0, maxMight: 8 },
    },
  ],
};
