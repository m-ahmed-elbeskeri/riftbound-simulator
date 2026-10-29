/**
 * Collection cards: mind-unl. Mind cards from Unleashed (UNL). See
 * runs/card-todo/mind-unl.json for the card list and runs/card-todo/BRIEF.md
 * for how this file is built; `tests/mind-unl.test.ts` fires every ability
 * here and records it in `tests/ledger/mind-unl.ts`.
 */
import {
  activated,
  addPower,
  createToken,
  dealDamage,
  delay,
  discardCost,
  draw,
  exhaustSelf,
  grantKeywordFor,
  ifThen,
  modifyMight,
  onSource,
  passive,
  predict,
  seq,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** "Play a ready 3 [M] Sprite unit token with [Temporary] to your base." */
const readySpriteToBase = createToken("sprite", 1, { ready: true, to: "base" });

// ---------------------------------------------------------------------------
// Holding, and the battlefield.
// ---------------------------------------------------------------------------

export const blueSentinel: CardInstance = {
  id: "blue-sentinel",
  name: "Blue Sentinel",
  tags: ["Mount Targon"],
  text: "[Shield 2] Your hold effects for holding here trigger an additional time. When I hold, [Add] [A] at the start of your next Main Phase.",
  type: "unit",
  cost: cost(4, "mind", 1),
  might: 4,
  shield: 2,
  domains: ["mind"],
  keywords: ["shield"],
  abilities: [
    { kind: "triggerEcho", on: "holdHere" },
    {
      // R317.1.a — scheduled, not added now: the pool would empty first.
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      effect: delay("nextMainPhase", addPower("any", 1)),
    },
  ],
};

export const gustwalker: CardInstance = {
  id: "gustwalker",
  name: "Gustwalker",
  tags: ["Dog", "Ionia"],
  text: "[Hunt 2] [Level 3][>] I have +1 [M] and [Ganking].",
  type: "unit",
  cost: cost(3, "mind", 1),
  might: 3,
  hunt: 2,
  domains: ["mind"],
  keywords: ["hunt"],
  abilities: [
    // R824 — while you have 3+ XP.
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "xpAtLeast", amount: 3 }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }, { when: "xpAtLeast", amount: 3 }),
  ],
};

export const gutterPalace: CardInstance = {
  id: "gutter-palace",
  name: "Gutter Palace",
  text: "At the start of your Beginning Phase, if you have exactly 4 cards in hand and exactly 4 units at battlefields, you win the game. Discard 1, Exhaust: Play a 1 [M] Bird unit token with [Deflect].",
  type: "gear",
  cost: cost(4),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.2.a.1 — the "if" right after the condition gates the trigger.
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      requires: {
        kind: "all",
        of: [
          { kind: "handSize", atMost: 4, atLeast: 4 },
          { kind: "friendlyUnitsAtBattlefields", exactly: 4 },
        ],
      },
      effect: { op: "winGame" },
    },
    // R355.2.a — to your base or a battlefield you control, as you choose.
    activated([discardCost(1), exhaustSelf], { op: "createTokensAtChosen", token: "bird", count: 1 }),
  ],
};

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const chakramDancer: CardInstance = {
  id: "chakram-dancer",
  name: "Chakram Dancer",
  tags: ["Bilgewater"],
  text: "[Ambush] When you play me, give your other units here [Shield] this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: ["ambush"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: { op: "eachUnitHere", controller: "friendly", excludeSource: true, effect: grantKeywordFor("shield", "thisTurn") },
    },
  ],
};

export const dramaticVisionary: CardInstance = {
  id: "dramatic-visionary",
  name: "Dramatic Visionary",
  tags: ["Ionia"],
  text: "[Deathknell][>] [Predict 2].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: predict(2) }],
};

export const fateWeaver: CardInstance = {
  id: "fate-weaver",
  name: "Fate Weaver",
  tags: ["Ionia"],
  text: "When you play me, look at the top 4 cards of your Main Deck. You may reveal a spell with Energy cost [4] or more from among them and draw it. Recycle the rest.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: { op: "lookAtTop", count: 4, keep: 1, optional: true, onlyType: "spell", minEnergy: 4 },
    },
  ],
};

export const icevaleArcher: CardInstance = {
  id: "icevale-archer",
  name: "Icevale Archer",
  tags: ["Freljord"],
  text: "When I attack, you may pay [1] to give a unit here -1 [M] this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — the cost after "you may" is the trigger's base cost.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }],
      targeting: { filters: [{ type: "unit", atSource: true }] },
      effect: modifyMight(-1, "thisTurn"),
    },
  ],
};

export const jhinMeticulousKiller: CardInstance = {
  id: "jhin-meticulous-killer",
  name: "Jhin, Meticulous Killer",
  supertypes: ["champion"],
  tags: ["Jhin", "Ionia"],
  text: "[Vision] If you've spent [4] or more to play a spell this turn, you may play me for [Mind].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: ["vision"],
  abilities: [
    // R356.1.a — "for [Mind]" replaces the base cost. "Spent [4] or more to
    // play a spell" is read as Energy paid for one spell.
    { kind: "alternateCost", cost: cost(0, "mind", 1), when: { kind: "spentOnSpellThisTurn", atLeast: 4 } },
  ],
};

export const lilliaFaeFawn: CardInstance = {
  id: "lillia-fae-fawn",
  name: "Lillia, Fae Fawn",
  supertypes: ["champion"],
  tags: ["Fae", "Lillia", "Ionia"],
  text: "[Accelerate] When I move from a location, play a 3 [M] Sprite unit token with [Temporary] there.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: ["accelerate"],
  abilities: [
    {
      // "There" is where the move started (R359.3.f.3), base included.
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      effect: createToken("sprite", 1, { to: "moveOrigin" }),
    },
  ],
};

export const ruinedRex: CardInstance = {
  id: "ruined-rex",
  name: "Ruined Rex",
  tags: ["Bilgewater"],
  text: "[Deathknell][>] Deal 4 to an enemy unit.",
  type: "unit",
  cost: cost(6, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: dealDamage(4, 0),
    },
  ],
};

export const soulShepherd: CardInstance = {
  id: "soul-shepherd",
  name: "Soul Shepherd",
  tags: ["Shadow Isles"],
  text: "Your token units have +1 [M].",
  type: "unit",
  cost: cost(5),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [passive({ target: "friendlyUnits", token: true }, { layer: "arithmetic", op: "addMight", amount: 1 })],
};

export const spectralCentaur: CardInstance = {
  id: "spectral-centaur",
  name: "Spectral Centaur",
  tags: ["Spirit", "Shadow Isles"],
  text: "When another friendly unit dies, give me +2 [M] this turn.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "friendly", other: true, cardType: "unit" },
      effect: onSource(modifyMight(2, "thisTurn")),
    },
  ],
};

export const spriteQueen: CardInstance = {
  id: "sprite-queen",
  name: "Sprite Queen",
  tags: ["Fae", "Ionia"],
  text: "When you play me or at the start of your Beginning Phase, play a ready 3 [M] Sprite unit token with [Temporary] to your base.",
  type: "unit",
  cost: cost(7, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: readySpriteToBase },
    { kind: "triggered", trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" }, effect: readySpriteToBase },
  ],
};

export const zileanTimeMage: CardInstance = {
  id: "zilean-time-mage",
  name: "Zilean, Time Mage",
  supertypes: ["champion"],
  tags: ["Icathia", "Zilean"],
  text: "Once each turn, if you would play a token unit while I'm at a battlefield, you may play that token and an additional copy of it instead.",
  type: "unit",
  cost: cost(5, "mind", 1),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "extraToken", atBattlefield: true, oncePerTurn: true }],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const crescentStrike: CardInstance = {
  id: "crescent-strike",
  name: "Crescent Strike",
  text: "[Action] Choose a battlefield and an enemy unit there. Deal 4 to that unit and 1 to each other enemy unit there.",
  type: "spell",
  cost: cost(3, "mind", 1),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "battlefield" }, { type: "unit", controller: "enemy", sameLocationAs: 0 }] },
      effect: seq(
        dealDamage(4, 1),
        { op: "eachUnitHere", atTargetIndex: 0, controller: "enemy", exceptTargetIndex: 1, effect: dealDamage(1, 0) },
      ),
    },
  ],
};

export const deadlyFlourish: CardInstance = {
  id: "deadly-flourish",
  name: "Deadly Flourish",
  text: "Deal 3 to an enemy unit. When it dies this turn, play a Gold gear token exhausted.",
  type: "spell",
  cost: cost(4),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // The death trigger is granted first, so a kill from the 3 is caught.
      // A Gold enters exhausted by default (R184.1, `createToken`).
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: seq({ op: "grantDeathEffect", targetIndex: 0, effect: createToken("gold") }, dealDamage(3, 0)),
    },
  ],
};

export const moonlightAffliction: CardInstance = {
  id: "moonlight-affliction",
  name: "Moonlight Affliction",
  text: "[Reaction] Give a unit -10 [M] this turn.",
  type: "spell",
  cost: cost(7),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [{ ...activated([], modifyMight(-10, "thisTurn"), "reaction"), targeting: { filters: [{ type: "unit" }] } }],
};

export const smokeAndMirrors: CardInstance = {
  id: "smoke-and-mirrors",
  name: "Smoke and Mirrors",
  text: "[Hidden] [Action] Choose a unit you control and another unit you control at a different location. If at least one of them has [Temporary], move each to the other's location. Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["mind"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "friendly", notAt: 0 }] },
      effect: seq(
        ifThen({ kind: "anyTargetHasKeyword", keyword: "temporary", indices: [0, 1] }, { op: "swapLocations", targetIndex: 0, otherIndex: 1 }),
        draw(1),
      ),
    },
  ],
};

export const spriteBurst: CardInstance = {
  id: "sprite-burst",
  name: "Sprite Burst",
  text: "Play two ready 3 [M] Sprite unit tokens with [Temporary].",
  type: "spell",
  cost: cost(5),
  domains: ["mind"],
  keywords: [],
  // No location is named, so each Sprite goes where a unit may be played
  // (R355.2.a): your base or a battlefield you control, chosen one at a time.
  abilities: [activated([], { op: "createTokensAtChosen", token: "sprite", count: 2, ready: true })],
};

export const turnToDust: CardInstance = {
  id: "turn-to-dust",
  name: "Turn to Dust",
  text: "Give a gear [Temporary].",
  type: "spell",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [{ ...activated([], grantKeywordFor("temporary", "permanent")), targeting: { filters: [{ type: "gear" }] } }],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const frigidJewel: CardInstance = {
  id: "frigid-jewel",
  name: "Frigid Jewel",
  text: "When you draw your second card each turn, give a friendly unit +2 [M] this turn.",
  type: "gear",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "cardDrawn", subject: "friendly", nth: 2 },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: modifyMight(2, "thisTurn"),
    },
  ],
};

export const spriteFountain: CardInstance = {
  id: "sprite-fountain",
  name: "Sprite Fountain",
  text: "[Temporary] When you play this, play a ready 3 [M] Sprite unit token with [Temporary] to your base. [Deathknell][>] Repeat this gear's play effect.",
  type: "gear",
  cost: cost(2, "mind", 1),
  domains: ["mind"],
  keywords: ["temporary"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: readySpriteToBase },
    { kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: readySpriteToBase },
  ],
};
