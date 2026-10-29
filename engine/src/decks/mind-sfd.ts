/**
 * Collection cards: mind-sfd. See runs/card-todo/mind-sfd.json for the card list
 * and runs/card-todo/BRIEF.md for how this file is built.
 *
 * Mind cards from Spiritforged (SFD) that no built-in deck list uses.
 * `tests/mind-sfd.test.ts` fires every ability here and records it in the
 * ledger (`tests/ledger/mind-sfd.ts`).
 */
import {
  activated,
  additionalCost,
  addPower,
  attachSelf,
  createToken,
  dealDamage,
  dealMightDamage,
  draw,
  entersReady,
  kill,
  mightPerUnit,
  mode,
  modifyMight,
  moveUnit,
  onSource,
  paidAdditionalCost,
  passive,
  ready,
  repeat,
  seq,
  ifYouDo,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const MIND = cost(0, "mind", 1);
const played = { on: "unitPlayed", subject: "self" } as const;
const gold = (count = 1): Effect => createToken("gold", count);

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

/** "Your Mechs have [X]" (R133.8): every friendly unit with the tag, this one included. */
const mechsHave = (keyword: "deflect" | "ganking" | "vision"): Ability =>
  passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "ability", op: "grantKeyword", keyword });

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const aspiringEngineer: CardInstance = {
  id: "aspiring-engineer",
  name: "Aspiring Engineer",
  tags: ["Piltover"],
  text: "When you play me, return a gear from your trash to your hand.",
  type: "unit",
  cost: cost(3, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: { op: "returnFromTrash", count: 1, cardType: "gear" } }],
};

export const bardMercurial: CardInstance = {
  id: "bard-mercurial",
  name: "Bard, Mercurial",
  supertypes: ["champion"],
  tags: ["Bard"],
  text: "You may exhaust your legend as an additional cost to play me. When you play me, if you paid the additional cost, move any number of your units to an open battlefield.",
  type: "unit",
  cost: cost(4, "mind", 1),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R356.2.b — an optional additional cost that is not a resource.
    additionalCost({ kind: "exhaustLegend" }),
    {
      // R383.2.a.1 — "if you paid" sits right after the condition, so it
      // gates the trigger. The battlefield is chosen as it finalizes (R355.5);
      // the units, any number of them, as it resolves.
      kind: "triggered",
      trigger: played,
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "battlefield", open: true }] },
      effect: { op: "moveUnitsToBattlefield", battlefieldIndex: 0 },
    },
  ],
};

export const breakneckMech: CardInstance = {
  id: "breakneck-mech",
  name: "Breakneck Mech",
  tags: ["Mech", "Yordle", "Bandle City"],
  text: "Your Mechs have [Deflect] and [Ganking]. I enter ready if you control another Mech.",
  type: "unit",
  cost: cost(8, "mind", 2),
  might: 7,
  domains: ["mind"],
  keywords: [],
  abilities: [
    mechsHave("deflect"),
    mechsHave("ganking"),
    // R369.3 — a conditional "I enter ready".
    entersReady({ kind: "controlsOtherUnits", atLeast: 1, tag: "Mech" }),
  ],
};

export const bubbleBot: CardInstance = {
  id: "bubble-bot",
  name: "Bubble Bot",
  tags: ["Mech", "Yordle", "Bandle City"],
  text: "When you play me, ready another friendly Mech.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      targeting: { filters: [{ type: "unit", controller: "friendly", tag: "Mech", excludeSource: true }] },
      effect: ready(0),
    },
  ],
};

export const cardSharp: CardInstance = {
  id: "card-sharp",
  name: "Card Sharp",
  tags: ["Bilgewater"],
  text: "When you play me, you and each opponent may play a Gold gear token exhausted. For each opponent who did, you play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R303.2.a — you first, then each opponent in turn order. An opponent
      // who takes theirs hands you one more as it happens, which is the same
      // count as tallying them at the end.
      kind: "triggered",
      trigger: played,
      effect: seq(
        { op: "youMay", name: "Play a Gold", effect: gold() },
        {
          op: "eachOpponentChooses",
          options: [
            { name: "Play a Gold", effect: seq({ op: "asChosenPlayer", playerIndex: 0, effect: gold() }, gold()) },
            { name: "Decline", effect: seq() },
          ],
        },
      ),
    },
  ],
};

export const dropboarder: CardInstance = {
  id: "dropboarder",
  name: "Dropboarder",
  tags: ["Zaun"],
  text: "When you play me, if you control two or more gear, ready me.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      requires: { kind: "controlsCardType", cardType: "gear", atLeast: 2 },
      effect: { op: "readySelf" },
    },
  ],
};

export const ezrealDashing: CardInstance = {
  id: "ezreal-dashing",
  name: "Ezreal, Dashing",
  supertypes: ["champion"],
  tags: ["Ezreal", "Piltover"],
  text: "When I attack or defend, deal damage equal to my Might to an enemy unit here. I don't deal combat damage. [Mind]: [Action] Move me to your base.",
  type: "unit",
  cost: cost(4, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R464.2.c — no designation named covers both attacking and defending.
      kind: "triggered",
      trigger: { on: "designated", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: dealMightDamage("source", 0),
    },
    // Vilemaw's shape: contributes nothing to combat damage (R465.2).
    passive({ target: "self" }, { layer: "ability", op: "silenceCombatDamage" }),
    activated([{ kind: "pay", cost: MIND }], onSource(moveUnit("base", 0)), "action"),
  ],
};

export const forecaster: CardInstance = {
  id: "forecaster",
  name: "Forecaster",
  tags: ["Mech", "Yordle", "Bandle City"],
  text: "Your Mechs have [Vision].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  // R817 — [Vision] expands to its trigger wherever it is granted, Forecaster
  // included, since it is a Mech itself.
  abilities: [mechsHave("vision")],
};

export const frostcoatCub: CardInstance = {
  id: "frostcoat-cub",
  name: "Frostcoat Cub",
  tags: ["Dog", "Freljord"],
  text: "You may pay [Mind] as an additional cost to play me. When you play me, if you paid the additional cost, give a unit -2 [M] this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    additionalCost(MIND),
    {
      kind: "triggered",
      trigger: played,
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "unit" }] },
      effect: modifyMight(-2, "thisTurn"),
    },
  ],
};

export const gearhead: CardInstance = {
  id: "gearhead",
  name: "Gearhead",
  tags: ["Zaun"],
  text: "[Accelerate] Each Equipment attached to me gives double its base Might bonus.",
  type: "unit",
  cost: cost(5),
  might: 3,
  domains: ["mind"],
  keywords: ["accelerate"],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "doubleEquipmentBonus" })],
};

export const ornnForgeGod: CardInstance = {
  id: "ornn-forge-god",
  name: "Ornn, Forge God",
  supertypes: ["champion"],
  tags: ["Ornn", "Freljord"],
  text: "[Deflect 2] [Weaponmaster] I have +1 [M] for each friendly gear.",
  type: "unit",
  cost: cost(6),
  might: 4,
  domains: ["mind"],
  keywords: ["deflect", "weaponmaster"],
  deflect: 2,
  abilities: [mightPerUnit(1, { controller: "friendly", cardType: "gear" })],
};

export const pickpocket: CardInstance = {
  id: "pickpocket",
  name: "Pickpocket",
  tags: ["Zaun"],
  text: "When you play me, you may kill a gear with Energy cost no more than [1]. If you do, play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.3.a — the "you may" opens the effect. A kill that went ahead is
      // what "if you do" asks after; R412 is not prevented by anything here.
      kind: "triggered",
      trigger: played,
      optional: true,
      targeting: { filters: [{ type: "gear", maxEnergy: 1 }] },
      effect: ifYouDo(kill(0), gold()),
    },
  ],
};

export const plunderingPoro: CardInstance = {
  id: "plundering-poro",
  name: "Plundering Poro",
  tags: ["Poro", "Pirate", "Bilgewater"],
  text: "When I conquer, play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, effect: gold() }],
};

export const prizeOfProgress: CardInstance = {
  id: "prize-of-progress",
  name: "Prize of Progress",
  tags: ["Mech", "Piltover"],
  text: "When you use an activated ability of a gear, give me +1 [M] this turn.",
  type: "unit",
  cost: cost(4, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "abilityActivated", subject: "friendly", sourceType: "gear" },
      effect: onSource(modifyMight(1, "thisTurn")),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const bellowsBreath: CardInstance = {
  id: "bellows-breath",
  name: "Bellows Breath",
  text: "[Action] [Repeat] [1][Mind] Deal 1 to up to three units at the same location.",
  type: "spell",
  cost: cost(1, "mind", 1),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [
    {
      // R355.13 — "up to three": each position may be declined. The second
      // and third are judged against where the first stands (R355.5).
      ...activated([], seq(dealDamage(1, 0), dealDamage(1, 1), dealDamage(1, 2)), "action"),
      targeting: {
        filters: [
          { type: "unit", optional: true },
          { type: "unit", optional: true, sameLocationAs: 0 },
          { type: "unit", optional: true, sameLocationAs: 0 },
        ],
      },
    },
    repeat({ energy: 1, power: { mind: 1 } }),
  ],
};

export const premonition: CardInstance = {
  id: "premonition",
  name: "Premonition",
  text: "[Reaction] Draw 3.",
  type: "spell",
  cost: cost(2, "mind", 3),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [activated([], draw(3), "reaction")],
};

export const productionSurge: CardInstance = {
  id: "production-surge",
  name: "Production Surge",
  text: "This costs [2] less if you control a Mech. Play a 3 [M] Mech unit token to your base. Draw 1.",
  type: "spell",
  cost: cost(4, "mind", 1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "controlsOtherUnits", atLeast: 1, tag: "Mech" } },
    activated([], seq(createToken("mech", 1, { to: "base" }), draw(1))),
  ],
};

export const rocketBarrage: CardInstance = {
  id: "rocket-barrage",
  name: "Rocket Barrage",
  text: "[Repeat] [4][Mind] Choose one: Deal 4 to a unit in a base. Kill a gear.",
  type: "spell",
  cost: cost(4, "mind", 1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R820.2.a — each execution picks its own mode and targets.
      ...activated([], dealDamage(4, 0)),
      modes: [
        mode(dealDamage(4, 0), { filters: [{ type: "unit", location: "base" }] }),
        mode(kill(0), { filters: [{ type: "gear" }] }),
      ],
    },
    repeat({ energy: 4, power: { mind: 1 } }),
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const chemtechCask: CardInstance = {
  id: "chemtech-cask",
  name: "Chemtech Cask",
  text: "When you play a spell on an opponent's turn, you may exhaust me to play a Gold gear token exhausted.",
  type: "gear",
  cost: cost(1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — the exhaust after "you may" is the trigger's base cost.
      kind: "triggered",
      trigger: { on: "spellPlayed", subject: "friendly" },
      requires: { kind: "opponentsTurn" },
      optional: true,
      costs: [{ kind: "exhaustSelf" }],
      effect: gold(),
    },
  ],
};

export const experimentalHexplate: CardInstance = {
  id: "experimental-hexplate",
  name: "Experimental Hexplate",
  tags: ["Equipment"],
  text: "[Equip] [Mind] (+1 [M]) I am a Mech.",
  type: "gear",
  cost: cost(1),
  domains: ["mind"],
  keywords: [],
  attachment: {
    mightBonus: 1,
    // R434.1.c — "I" in the appended text is the unit it is attached to.
    abilities: [passive({ target: "self" }, { layer: "trait", op: "addTag", tag: "Mech" })],
  },
  abilities: [equip(MIND)],
};

export const hextechAnomaly: CardInstance = {
  id: "hextech-anomaly",
  name: "Hextech Anomaly",
  text: "Exhaust: [Reaction] Pay any amount of [A] to [Add] that much Energy.",
  type: "gear",
  cost: cost(3, "mind", 1),
  domains: ["mind"],
  keywords: [],
  // The amount is chosen as it resolves (mechanic-survey.md).
  abilities: [activated([{ kind: "exhaustSelf" }], { op: "payXAddEnergy" }, "reaction")],
};

export const sealOfInsight: CardInstance = {
  id: "seal-of-insight",
  name: "Seal of Insight",
  text: "Exhaust: [Reaction] [Add] [Mind].",
  type: "gear",
  cost: cost(0, "mind", 1),
  domains: ["mind"],
  keywords: [],
  abilities: [activated([{ kind: "exhaustSelf" }], addPower("mind", 1), "reaction")],
};

export const temporalPortal: CardInstance = {
  id: "temporal-portal",
  name: "Temporal Portal",
  text: "[A], Exhaust: Give the next spell you play this turn [Repeat] equal to its cost.",
  type: "gear",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  abilities: [
    activated([{ kind: "pay", cost: { energy: 0, power: {}, anyPower: 1 } }, { kind: "exhaustSelf" }], { op: "nextSpellRepeat" }),
  ],
};

export const theZeroDrive: CardInstance = {
  id: "the-zero-drive",
  name: "The Zero Drive",
  tags: ["Equipment"],
  text: "[Equip] [1][Mind] (+2 [M]) [Deathknell]: Banish me. [3][Mind], Banish this: Play all units banished with this, ignoring their costs. Use only if unattached.",
  type: "gear",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  attachment: {
    mightBonus: 2,
    // "Me" is the equipped unit: when it dies it is banished *with this*.
    abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: { op: "banishWithEquipment", gearName: "The Zero Drive" } }],
  },
  abilities: [
    equip(cost(1, "mind", 1)),
    {
      // R718.2 already silences this while attached; the `when` says so out
      // loud and keeps `legalActions` from offering it.
      ...activated([{ kind: "pay", cost: cost(3, "mind", 1) }, { kind: "banishSelf" }], { op: "playAllBanishedWithSource" }),
      when: { kind: "sourceUnattached" },
    },
  ],
};

export const worldAtlas: CardInstance = {
  id: "world-atlas",
  name: "World Atlas",
  tags: ["Equipment"],
  text: "[Equip] [Mind] (+2 [M]) When I hold, play two Gold gear tokens exhausted.",
  type: "gear",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  attachment: {
    mightBonus: 2,
    abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: gold(2) }],
  },
  abilities: [equip(MIND)],
};
