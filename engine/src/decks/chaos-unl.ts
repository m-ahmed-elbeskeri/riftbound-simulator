/**
 * Chaos cards from Unleashed (UNL) that no built-in deck list uses. Registered
 * in `collection.ts`; `tests/chaos-unl.test.ts` fires every ability here and
 * records it in the ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  additionalCost,
  chosenCost,
  discard,
  draw,
  entersReady,
  exhaust,
  gainXP,
  grantKeywordFor,
  ifThen,
  keywordAura,
  modifyMight,
  moveUnit,
  onSource,
  paidAdditionalCost,
  predict,
  restrict,
  returnToHand,
  seq,
  stun,
  takeControl,
} from "../builders.js";
import type { Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const played = { on: "unitPlayed", subject: "self" } as const;

export const anglerBeast: CardInstance = {
  id: "angler-beast",
  name: "Angler Beast",
  tags: ["Bilgewater"],
  text: "When you play me, return all units with 2 [M] or less to their owners' hands.",
  type: "unit",
  cost: cost(5, "chaos", 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      effect: { op: "eachUnitHere", anywhere: true, effect: ifThen({ kind: "targetMight", atMost: 2, targetIndex: 0 }, returnToHand(0)) },
    },
  ],
};

export const bewitchingSpirit: CardInstance = {
  id: "bewitching-spirit",
  name: "Bewitching Spirit",
  tags: ["Spirit", "Shadow Isles"],
  text: "When you play me, choose a player. They discard 1.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, targeting: { filters: [{ type: "player" }] }, effect: discard(1, 0) }],
};

export const blastCone: CardInstance = {
  id: "blast-cone",
  name: "Blast Cone",
  text: "When you play this, you may move an enemy unit. When you move an enemy unit, you may exhaust this to [Stun] it.",
  type: "gear",
  cost: cost(4, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "enemy" }, { type: "location", notLocationOf: 0, anyBase: true }] },
      effect: { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
    },
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "enemy", byYou: true },
      optional: true,
      costs: [{ kind: "exhaustSelf" }],
      targetsSubject: true,
      effect: stun(0),
    },
  ],
};

export const boneSkewer: CardInstance = {
  id: "bone-skewer",
  name: "Bone Skewer",
  text: "[Hidden] Choose a battlefield. An opponent reveals their hand. You may choose a unit from it. They play that unit to that battlefield, ignoring any and all costs. If they do, then do this: [Stun] it.",
  type: "spell",
  cost: cost(2, "chaos", 1),
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    { ...activated([], { op: "opponentPlaysFromHand", battlefieldIndex: 0 }), targeting: { filters: [{ type: "battlefield" }] } },
  ],
};

const conscripted: Effect = seq(takeControl("permanent", { recall: true }), exhaust(0));
export const conscription: CardInstance = {
  id: "conscription",
  name: "Conscription",
  text: "You may spend 5 XP as an additional cost to play this. Choose an enemy unit at a battlefield with 3 [M] or less. If you paid the additional cost, choose any enemy unit at a battlefield instead. Take control of it, exhaust it, and recall it.",
  type: "spell",
  cost: cost(5, "chaos", 2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    additionalCost({ kind: "spendXP", amount: 5 }),
    {
      // Any enemy unit at a battlefield may be named; without the XP, one
      // over 3 Might is left alone on resolution (mechanic-survey.md).
      ...activated([], ifThen(paidAdditionalCost, conscripted, ifThen({ kind: "targetMight", atMost: 3, targetIndex: 0 }, conscripted))),
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
    },
  ],
};

export const crescentGuardian: CardInstance = {
  id: "crescent-guardian",
  name: "Crescent Guardian",
  tags: ["Mount Targon"],
  text: "If you've played a spell this turn, you may pay [Chaos] as an additional cost to play me. If you do, I enter ready.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "additionalCost", optional: true, costs: [{ kind: "pay", cost: cost(0, "chaos", 1) }], when: { kind: "playedSpellThisTurn" } },
    entersReady(paidAdditionalCost),
  ],
};

export const cursedSarcophagus: CardInstance = {
  id: "cursed-sarcophagus",
  name: "Cursed Sarcophagus",
  text: "When you play this, banish all units from your trash. Exhaust: Play a unit banished with this.",
  type: "gear",
  cost: cost(4, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: played, effect: { op: "banishTrashUnitsWithSource" } },
    // The play itself is the ordinary play action, paying the unit's cost.
    activated([{ kind: "exhaustSelf" }], { op: "playBanishedWithSource" }),
  ],
};

export const deathFromBelow: CardInstance = {
  id: "death-from-below",
  name: "Death from Below",
  supertypes: ["signature"],
  tags: ["Pyke"],
  text: "Kill a unit at a battlefield. Then, if it had 3 [M] or less, do this: You may play this from your trash for [A].",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 4, power: {}, anyPower: 1 },
  domains: ["fury", "chaos"],
  keywords: [],
  abilities: [
    {
      // "For [A]": the Energy is waived, which leaves exactly its [A]. The
      // Might is read before the kill, as it last was (R710).
      ...activated(
        [],
        seq(
          ifThen(
            { kind: "targetMight", atMost: 3, targetIndex: 0 },
            { op: "grantPlayFromTrash", onlySource: true, waiveEnergy: true, immediate: true, duration: "thisTurn" },
          ),
          { op: "kill", targetIndex: 0 },
        ),
      ),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

export const evershadeStalker: CardInstance = {
  id: "evershade-stalker",
  name: "Evershade Stalker",
  tags: ["Shadow Isles"],
  text: "When you play me, discard 1, then draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: seq(discard(1), draw(1)) }],
};

export const heedlessResurrection: CardInstance = {
  id: "heedless-resurrection",
  name: "Heedless Resurrection",
  text: "[Reaction] As an additional cost to play this, kill a friendly unit. Play a unit from your trash that costs no more Energy and no more Power than the killed unit, ignoring its cost.",
  type: "spell",
  cost: cost(2, "chaos", 1),
  domains: ["chaos"],
  keywords: ["reaction"],
  abilities: [
    additionalCost(chosenCost("kill", { type: "unit", controller: "friendly" }), false),
    activated([], { op: "playFromTrashUpToPaid" }, "reaction"),
  ],
};

export const insightfulInvestigator: CardInstance = {
  id: "insightful-investigator",
  name: "Insightful Investigator",
  tags: ["Piltover"],
  text: "When you play me, choose an opponent. They reveal their hand. You may pay 2 XP to choose a card from their hand. If you do, they discard that card and draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: { op: "investigateHand", xp: 2 } }],
};

export const isolate: CardInstance = {
  id: "isolate",
  name: "Isolate",
  text: "Move an enemy unit from a battlefield to its base. Then, if there's an enemy unit alone at that battlefield, draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { ...activated([], { op: "isolate", targetIndex: 0 }), targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] } },
  ],
};

export const lunarBoon: CardInstance = {
  id: "lunar-boon",
  name: "Lunar Boon",
  text: "[Reaction] Discard 1, then draw 2.",
  type: "spell",
  cost: cost(3),
  domains: ["chaos"],
  keywords: ["reaction"],
  abilities: [activated([], seq(discard(1), draw(2)), "reaction")],
};

export const maduliTheGatekeeper: CardInstance = {
  id: "maduli-the-gatekeeper",
  name: "Maduli the Gatekeeper",
  tags: ["Bandle City"],
  text: "I can't be readied. [Chaos]: Move me to an occupied enemy battlefield if my Might is greater than the total Might of enemy units there.",
  type: "unit",
  cost: cost(7, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    restrict({ what: "beReadied" }),
    {
      ...activated([{ kind: "pay", cost: cost(0, "chaos", 1) }], { op: "moveSourceIfStronger", battlefieldIndex: 0 }),
      targeting: { filters: [{ type: "battlefield" }] },
    },
  ],
};

export const megatusk: CardInstance = {
  id: "megatusk",
  name: "Megatusk",
  tags: ["Bilgewater"],
  text: "Spend 3 XP: Give your units here [Ganking] this turn.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    activated([{ kind: "spendXP", amount: 3 }], { op: "eachUnitHere", controller: "friendly", effect: grantKeywordFor("ganking", "thisTurn") }),
  ],
};

export const misterRoot: CardInstance = {
  id: "mister-root",
  name: "Mister Root",
  tags: ["Fae", "Ionia"],
  text: "[Accelerate] When I move to a battlefield, gain 2 XP.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["chaos"],
  keywords: ["accelerate"],
  abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "self", to: "battlefield" }, effect: gainXP(2) }],
};

export const scryersBloom: CardInstance = {
  id: "scryers-bloom",
  name: "Scryer's Bloom",
  text: "This enters exhausted. Kill this, [1], Exhaust: [Predict 2], then draw 1. Gain 1 XP.",
  type: "gear",
  cost: cost(1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "entryReplacement", exhausted: true },
    // "Kill this" is paid as the effect's first step (mechanic-survey.md).
    activated(
      [{ kind: "pay", cost: cost(1) }, { kind: "exhaustSelf" }],
      seq(onSource({ op: "kill", targetIndex: 0 }), predict(2), draw(1), gainXP(1)),
    ),
  ],
};

export const sinisterPoro: CardInstance = {
  id: "sinister-poro",
  name: "Sinister Poro",
  tags: ["Poro", "Shadow Isles"],
  text: "When I attack, you may pay [1] to move an enemy unit here to its base.",
  type: "unit",
  cost: cost(2, "chaos", 1),
  might: 1,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(1) }],
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: moveUnit("base", 0),
    },
  ],
};

export const syndraTranscendent: CardInstance = {
  id: "syndra-transcendent",
  name: "Syndra, Transcendent",
  supertypes: ["champion"],
  tags: ["Ionia", "Syndra"],
  text: "While I'm in a showdown, your spells have [Repeat] [2][Chaos].",
  type: "unit",
  cost: cost(6, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    keywordAura({
      affects: "friendly",
      match: { type: "spell" },
      keyword: "repeat",
      costs: [{ energy: 2, power: { chaos: 1 } }],
      when: { kind: "inShowdown", here: true },
    }),
  ],
};

export const theList: CardInstance = {
  id: "the-list",
  name: "The List",
  text: "As you play this, name a tag. Exhaust: Give a unit with the named tag -2 [M] this turn.",
  type: "gear",
  cost: cost(1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // Named as it enters rather than "as you play" (mechanic-survey.md).
    { kind: "triggered", trigger: played, effect: { op: "nameTag" } },
    { ...activated([{ kind: "exhaustSelf" }], modifyMight(-2, "thisTurn")), targeting: { filters: [{ type: "unit", sourceNamedTag: true }] } },
  ],
};

export const viciousSnapjaws: CardInstance = {
  id: "vicious-snapjaws",
  name: "Vicious Snapjaws",
  tags: ["Bilgewater"],
  text: "When another friendly unit dies, gain 1 XP.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "friendly", other: true }, effect: gainXP(1) }],
};

export const voidAssault: CardInstance = {
  id: "void-assault",
  name: "Void Assault",
  supertypes: ["signature"],
  tags: ["Kha'Zix"],
  text: "Move a friendly unit, then move an enemy unit.",
  type: "spell",
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["body", "chaos"],
  keywords: [],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
          { op: "moveUnit", targetIndex: 2, to: "chosenLocation", atTargetIndex: 3 },
        ),
      ),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "location", notLocationOf: 0 },
          { type: "unit", controller: "enemy" },
          // "(If they both move to a battlefield you don't control, you're
          // the attacker.)" Its own instruction's choice, so it may name the
          // battlefield the friendly unit went to.
          { type: "location", notLocationOf: 2, anyBase: true, again: true },
        ],
      },
    },
  ],
};

export const walkingRoost: CardInstance = {
  id: "walking-roost",
  name: "Walking Roost",
  tags: ["Shadow Isles"],
  text: "[Deflect] When you play me, choose an opponent. They play a 1 [M] Bird unit token with [Deflect].",
  type: "unit",
  cost: cost(5),
  might: 6,
  domains: ["chaos"],
  keywords: ["deflect"],
  abilities: [{ kind: "triggered", trigger: played, effect: { op: "asOpponent", effect: { op: "createToken", token: "bird", count: 1 } } }],
};

export const dianaNoLongerHuman: CardInstance = {
  id: "diana-no-longer-human",
  name: "Diana, No Longer Human",
  supertypes: ["champion"],
  tags: ["Diana", "Mount Targon"],
  text: "[Ambush] When you play a spell, give me +2 [M] this turn.",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 3,
  domains: ["chaos"],
  keywords: ["ambush"],
  abilities: [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly" }, effect: onSource(modifyMight(2, "thisTurn")) }],
};
