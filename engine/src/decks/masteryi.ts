import {
  aloneThere,
  doubleMight,
  draw,
  flow,
  gainXP,
  kill,
  modifyMight,
  moveUnit,
  passive,
  untargetable,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import { FREE } from "../cost.js";
import type { CardInstance, Cost, Domain, Keyword } from "../state.js";

/**
 * Deck 7 — **Wuju Bladesman** (Master Yi, Calm / Body). A combat list: a
 * champion that levels into [Deflect] and [Ganking], pump spells, and a
 * Legend that pays for defending alone. Cards already authored for another
 * list — Defy, Discipline, En Garde (Vex); First Mate, Pit Rookie, Punch
 * First, Rampage, Sabotage, Rengar, Trophy Hunter, Emperor's Dais, Star
 * Spring (Rengar); Scuttle Crab, Zhonya's Hourglass (Akali) — are imported by
 * `index.ts` rather than written twice.
 *
 * Disarming Rake, Fiora, Peerless and Decree of Focus are the sideboard; they
 * are authored here so the deck search can see them, and are not in the
 * stock list.
 */

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** R802 — a granted keyword, gated on [Level N] (R824.1.b.1). */
const atLevel = (n: number, keyword: Keyword): Ability =>
  passive(
    { target: "self" },
    { layer: "ability", op: "grantKeyword", keyword },
    { when: "xpAtLeast", amount: n },
  );

export const wujuBladesman: CardInstance = {
  id: "wuju-bladesman",
  // Printed "Wuju Bladesman - Starter" in the card data; the suffix is the
  // product it shipped in, not part of the Legend's name.
  name: "Wuju Bladesman",
  tags: ["Master Yi"],
  text: "While a friendly unit defends alone, it gets +2 [M].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "body"],
  abilities: [
    // R107.4.c — the Legend is a Game Object, and this is a passive over the
    // board like any anthem. R464.2.e's defender designation is "defends";
    // "alone" is Lonely Poro's reminder: no other friendly unit there.
    passive(
      { target: "friendlyUnits" },
      { layer: "arithmetic", op: "addMight", amount: 2 },
      { when: "defendingAlone" },
    ),
  ],
};

export const masterYiTempered: CardInstance = {
  id: "master-yi-tempered",
  name: "Master Yi, Tempered",
  supertypes: ["champion"],
  tags: ["Master Yi", "Ionia"],
  text: "[Hunt 2] [Level 6][>] I have [Deflect] and [Ganking].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  // R823.1.c — "When I Conquer or Hold, my controller gains 2 XP."
  keywords: ["hunt"],
  hunt: 2,
  abilities: [
    // R824 — "While you have 6 or more XP", read against the current
    // controller (R824.1.c.1). R809.1.b.3 makes the bare [Deflect] worth 1.
    atLevel(6, "deflect"),
    atLevel(6, "ganking"),
  ],
};

/**
 * "Move an enemy unit." R446.1 allows any space to any other, and the spell
 * names none, so the caster picks the destination: a unit at a battlefield may
 * go to its base, and any enemy unit may go to a chosen battlefield. The two
 * arms are how a destination that is either kind of place gets chosen —
 * together they are exactly the moves the text allows. R447.2.c's recall
 * covers a battlefield it cannot enter.
 */
export const charm: CardInstance = {
  id: "charm",
  name: "Charm",
  text: "Move an enemy unit.",
  type: "spell",
  cost: cost(1, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: moveUnit("base", 0),
      modes: [
        {
          // To its base — "its" is its controller's (R454's base).
          effect: moveUnit("base", 0),
          targeting: {
            filters: [{ type: "unit", controller: "enemy", location: "battlefield" }],
          },
        },
        {
          // To a battlefield, from its base or from another battlefield.
          effect: { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
          targeting: {
            // R446.1, R355.16 — the battlefield it already stands at is no
            // destination, so it is not offered.
            filters: [{ type: "unit", controller: "enemy" }, { type: "battlefield", notLocationOf: 0 }],
          },
        },
      ],
    },
  ],
};

export const lonelyPoro: CardInstance = {
  id: "lonely-poro",
  name: "Lonely Poro",
  tags: ["Poro", "Freljord"],
  text: "[Deathknell] — If I died alone, draw 1.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // [Deathknell] — "when I die, get the effect".
      trigger: { on: "permanentKilled", subject: "self" },
      // R383.2.a.1 — the "if" sits right after the condition, so it gates the
      // trigger. Asked where it died (R323.4): no other friendly unit there.
      requires: aloneThere("source", "friendly"),
      effect: draw(1),
    },
  ],
};

export const ruinRunner: CardInstance = {
  id: "ruin-runner",
  name: "Ruin Runner",
  tags: ["Shurima"],
  text: "I can't be chosen by enemy spells and abilities.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [untargetable("enemy")],
};

export const notSoFast: CardInstance = {
  id: "not-so-fast",
  name: "Not So Fast",
  text: "[Reaction] Counter an enemy spell or ability that chooses a friendly unit or gear.",
  type: "spell",
  cost: cost(2, "calm", 1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: {
        filters: [
          {
            type: "spellOnChain",
            controller: "enemy",
            // R123 — an ability on the chain is a Game Object too.
            orAbility: true,
            choosesFriendly: ["unit", "gear"],
          },
        ],
      },
      // R425.1.a — countered, it does nothing and leaves the chain.
      effect: { op: "counterSpell", targetIndex: 0, orAbility: true },
    },
  ],
};

export const alphaStrike: CardInstance = {
  id: "alpha-strike",
  name: "Alpha Strike",
  supertypes: ["signature"],
  tags: ["Master Yi"],
  text: "[Action] Choose a friendly unit. It deals damage equal to its Might split among enemy units at battlefields. Then for each unit this kills, do this: Gain 1 XP.",
  type: "spell",
  // The printed Power pip is a Calm/Body hybrid. `Cost` has no hybrid, so it
  // is [A]: identical inside this deck's identity, where every rune is one of
  // the two — the same reading Guerilla Warfare takes.
  cost: { energy: 3, power: {}, anyPower: 1 },
  domains: ["calm", "body"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      // R355.14 — the recipients are placed point by point on resolution,
      // rather than chosen as targets when it is played; see the survey.
      effect: {
        op: "splitDamage",
        targetIndex: 0,
        among: { type: "unit", controller: "enemy", location: "battlefield" },
        perKill: gainXP(1),
      },
    },
  ],
};

export const onslaught: CardInstance = {
  id: "onslaught",
  name: "Onslaught",
  text: "Give a unit +6 [M] this turn. [Flow] [4]",
  type: "spell",
  cost: cost(4),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      effect: modifyMight(6, "thisTurn"),
    },
    // R829 — played from the trash for [4] instead, then banished.
    flow(cost(4)),
  ],
};

export const groveOfTheGodWillow: CardInstance = {
  id: "grove-of-the-god-willow",
  name: "Grove of the God-Willow",
  text: "When you hold here, draw 1.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R471.2 — a Hold ability triggers at the battlefield that scored.
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      effect: draw(1),
    },
  ],
};

// ---------------------------------------------------------------------------
// The sideboard.
// ---------------------------------------------------------------------------

export const disarmingRake: CardInstance = {
  id: "disarming-rake",
  name: "Disarming Rake",
  tags: ["Demacia"],
  text: "When you play me, you may kill a gear.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.3.a — "you may" first, so performing it is decided at
      // finalization. Any gear, either side's.
      optional: true,
      targeting: { filters: [{ type: "gear" }] },
      effect: kill(0),
    },
  ],
};

export const fioraPeerless: CardInstance = {
  id: "fiora-peerless",
  name: "Fiora, Peerless",
  supertypes: ["champion"],
  tags: ["Fiora", "Demacia"],
  text: "When I attack or defend one on one, double my Might this combat.",
  type: "unit",
  cost: cost(3, "body", 1),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R464.2.c.3/R464.2.e — either designation arriving.
      trigger: { on: "designated", subject: "self" },
      // "one on one" is part of the condition (R383.2.a.1): one attacking
      // unit, one defending unit.
      requires: { kind: "oneOnOne" },
      targetsSource: true,
      // R432.1.a — the doubling is snapshotted as a fixed increase.
      effect: doubleMight("thisCombat"),
    },
  ],
};

export const decreeOfFocus: CardInstance = {
  id: "decree-of-focus",
  name: "Decree of Focus",
  text: "[Reaction] Choose a friendly unit that's in combat with an enemy Fury unit or that's being chosen by an enemy Fury spell. Give it +4 [M] this turn.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: {
        filters: [{ type: "unit", controller: "friendly", menacedByDomain: "fury" }],
      },
      effect: modifyMight(4, "thisTurn"),
    },
  ],
};
