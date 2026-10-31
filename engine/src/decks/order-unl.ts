/**
 * Collection cards: order-unl. See runs/card-todo/order-unl.json for the card list
 * and runs/card-todo/BRIEF.md for how this file is built.
 *
 * Order cards from Unleashed (UNL). `tests/order-unl.test.ts` fires every
 * triggered and activated ability here and records it in the ledger.
 */
import {
  activated,
  additionalCost,
  attachSelf,
  buff,
  channel,
  createToken,
  draw,
  entersReady,
  exhaust,
  exhaustSelf,
  forEachPlayer,
  gainXP,
  heal,
  ifThen,
  kill,
  modifyMight,
  onSource,
  passive,
  recall,
  scorePoint,
  seq,
  stun,
} from "../builders.js";
import type { AbilityCost, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** Ivern's garden: "a Bird, Cat, Dog, or Poro". */
const GARDEN = ["Bird", "Cat", "Dog", "Poro"];

/** [Deathknell] is "when I die, get the effect" — a death trigger. */
const deathknell = { on: "permanentKilled", subject: "self" } as const;
const playedMe = { on: "unitPlayed", subject: "self" } as const;

/** "Each player / each opponent must kill one of their units." */
const eachKillsOne = (who: "each" | "eachOpponent"): Effect =>
  forEachPlayer({ op: "killOwnChosen", cardType: "unit", playerIndex: 0 }, who);

// ---------------------------------------------------------------------------
// Keywords and passives.
// ---------------------------------------------------------------------------

export const bandleSoldier: CardInstance = {
  id: "bandle-soldier",
  name: "Bandle Soldier",
  tags: ["Yordle", "Bandle City"],
  text: "[Level 3][>] I enter ready. (While you have 3+ XP, get the effect.)",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  // R824 — [Level 3] gates the entry replacement on its controller's XP as it
  // enters, which is when R369.3 applies it.
  abilities: [entersReady({ kind: "hasXP", atLeast: 3 })],
};

export const crimsonPigeons: CardInstance = {
  id: "crimson-pigeons",
  name: "Crimson Pigeons",
  tags: ["Bird", "Noxus"],
  text: "I have +2 [M] while I'm attacking with another unit.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "attackingWithAnother" })],
};

export const galioIndefatigable: CardInstance = {
  id: "galio-indefatigable",
  name: "Galio, Indefatigable",
  supertypes: ["champion"],
  tags: ["Demacia", "Galio"],
  text: "[Deflect] [Tank] I don't deal combat damage.",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: ["deflect", "tank"],
  // Vilemaw's "don't deal combat damage", on himself (R423.1.b's sense).
  abilities: [passive({ target: "self" }, { layer: "ability", op: "silenceCombatDamage" })],
};

export const mageseekerInvestigator: CardInstance = {
  id: "mageseeker-investigator",
  name: "Mageseeker Investigator",
  tags: ["Demacia"],
  text: "Opponents must pay [A] for each unit beyond the first to move multiple units to my battlefield at the same time.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: [],
  // R144.3's group Standard Move (mechanic-survey.md for moves by effects).
  abilities: [{ kind: "groupMoveTax", perExtraUnit: { energy: 0, power: {}, anyPower: 1 } }],
};

export const poppyDefenderOfTheMeek: CardInstance = {
  id: "poppy-defender-of-the-meek",
  name: "Poppy, Defender of the Meek",
  supertypes: ["champion"],
  tags: ["Yordle", "Demacia", "Poppy"],
  text: "You may spend 3 XP as an additional cost to play me. If you do, I cost [3] less. [Ambush] [Tank]",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: ["ambush", "tank"],
  abilities: [
    additionalCost({ kind: "spendXP", amount: 3 }),
    // R356.4 — the reduction belongs to a play that paid the XP (R205).
    { kind: "costModifier", reduce: { energy: 3 }, ifPaidOptional: true },
  ],
};

// ---------------------------------------------------------------------------
// [Deathknell].
// ---------------------------------------------------------------------------

export const blackRoseDignitary: CardInstance = {
  id: "black-rose-dignitary",
  name: "Black Rose Dignitary",
  tags: ["Noxus"],
  text: "[Assault] [Deathknell][>] Channel 1 rune exhausted.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["order"],
  keywords: ["assault"],
  abilities: [{ kind: "triggered", trigger: deathknell, effect: channel(1, { exhausted: true }) }],
};

export const carrionDredger: CardInstance = {
  id: "carrion-dredger",
  name: "Carrion Dredger",
  tags: ["Mech", "Zaun"],
  text: "[Deathknell][>] Play a 1 [M] Bird unit token with [Deflect] to your base.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: deathknell, effect: createToken("bird", 1, { to: "base" }) }],
};

export const leblancFragmented: CardInstance = {
  id: "leblanc-fragmented",
  name: "LeBlanc, Fragmented",
  supertypes: ["champion"],
  tags: ["Noxus", "LeBlanc"],
  text: "[Assault] [Deathknell][>] Draw 1. If it's your Beginning Phase, draw 2 instead.",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: ["assault"],
  abilities: [
    // "Instead" sits after the instruction, so it is asked on resolution.
    { kind: "triggered", trigger: deathknell, effect: ifThen({ kind: "yourBeginningPhase" }, draw(2), draw(1)) },
  ],
};

export const loyalPoro: CardInstance = {
  id: "loyal-poro",
  name: "Loyal Poro",
  tags: ["Poro", "Freljord"],
  text: "[Deathknell][>] If I didn't die alone, draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: deathknell,
      // R383.2.a.1 — the "if" follows the condition, so it gates the trigger.
      // Lonely Poro's test, negated: another friendly unit stood where it died.
      requires: { kind: "not", of: { kind: "aloneThere", subject: "source", units: "friendly" } },
      effect: draw(1),
    },
  ],
};

export const riftHerald: CardInstance = {
  id: "rift-herald",
  name: "Rift Herald",
  tags: ["The Void"],
  text: "When I move to a battlefield, look at the top 3 cards of your Main Deck. You may reveal a unit from among them and draw it. Recycle the rest. [Deathknell][>] Play a unit from your hand to your base, ignoring its Energy cost.",
  type: "unit",
  cost: cost(8, "order", 1),
  might: 7,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      effect: { op: "lookAtTop", count: 3, keep: 1, optional: true, onlyType: "unit" },
    },
    // R128.6 — "Play a unit from your hand" specifies a type of card in a private
    // zone, so its controller cannot be made to; it may be ignored (no "may").
    { kind: "triggered", trigger: deathknell, effect: { op: "playFromHand", ignore: "energy", toBase: true, optional: true } },
  ],
};

// ---------------------------------------------------------------------------
// Played, and what playing does.
// ---------------------------------------------------------------------------

export const asheFocused: CardInstance = {
  id: "ashe-focused",
  name: "Ashe, Focused",
  supertypes: ["champion"],
  tags: ["Freljord", "Ashe"],
  text: "When you play me, choose an opponent. They reveal their hand. Choose a card revealed this way and banish it. When they hold, return it to their hand (even if I'm no longer on the board).",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: playedMe,
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
      effect: { op: "banishFromOpponentHand", playerIndex: 0 },
    },
  ],
};

/** "You may kill a friendly unit as an additional cost … I cost less by its cost." */
const killForAtakhan: AbilityCost = {
  kind: "chosen",
  does: "kill",
  from: { type: "unit", controller: "friendly" },
  count: 1,
  reduceByItsCost: "order",
};

export const atakhan: CardInstance = {
  id: "atakhan",
  name: "Atakhan",
  tags: ["Noxus", "Demon"],
  text: "You may kill a friendly unit as an additional cost to play me. If you do, I cost [1] less for each Energy it costs and [Order] less for each Power it costs. [Ganking] When I attack, the defender must kill one of their units here.",
  type: "unit",
  cost: cost(10, "order", 3),
  might: 7,
  domains: ["order"],
  keywords: ["ganking"],
  abilities: [
    additionalCost(killForAtakhan),
    { kind: "triggered", trigger: { on: "designated", subject: "self", designation: "attacker" }, effect: { op: "defenderKillsHere" } },
  ],
};

export const ivernFriendToAll: CardInstance = {
  id: "ivern-friend-to-all",
  name: "Ivern, Friend to All",
  supertypes: ["champion"],
  tags: ["Ivern", "Ionia"],
  text: "As you play me, choose Bird, Cat, Dog, or Poro. I gain that tag. When I conquer or hold, score 1 point if your units have all of the following tags among them: Bird, Cat, Dog, and Poro.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [
    // "As you play me" is chosen as his play resolves, The List's reading of
    // the same words (mechanic-survey.md).
    { kind: "triggered", trigger: playedMe, effect: { op: "nameTag", among: GARDEN, gain: true } },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here" },
      effect: ifThen({ kind: "tagsAmongUnits", tags: GARDEN, atLeast: 4 }, scorePoint(1)),
    },
  ],
};

export const safetyInspector: CardInstance = {
  id: "safety-inspector",
  name: "Safety Inspector",
  tags: ["Yordle", "Bandle City"],
  text: "You may spend 3 XP as an additional cost to play me. When you play me, each player must kill one of their units. If you paid my additional cost, you don't kill a unit this way.",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    additionalCost({ kind: "spendXP", amount: 3 }),
    // R303.2.a — each player in turn order, each choosing their own (R412).
    { kind: "triggered", trigger: playedMe, effect: ifThen({ kind: "paidAdditionalCost" }, eachKillsOne("eachOpponent"), eachKillsOne("each")) },
  ],
};

export const scrutinizingSergeant: CardInstance = {
  id: "scrutinizing-sergeant",
  name: "Scrutinizing Sergeant",
  tags: ["Elite", "Demacia"],
  text: "When you play me, gain 1 XP for each friendly unit.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["order"],
  keywords: [],
  // Counted as it resolves, the Sergeant among them.
  abilities: [{ kind: "triggered", trigger: playedMe, effect: { op: "gainXP", amount: 1, perFriendlyUnit: true } }],
};

export const stalkingWolf: CardInstance = {
  id: "stalking-wolf",
  name: "Stalking Wolf",
  tags: ["Dog", "Freljord"],
  // Vendetta errata (2026-07-23): "You may [Ambush] me to its battlefield":
  // the play there is [Ambush]'s, which is how it was already read below.
  text: "[Ambush] As an additional cost to play me, kill a Bird, Cat, Dog, or Poro you control. You may [Ambush] me to its battlefield, even if you don't have other units there.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: ["ambush"],
  abilities: [
    // R356.2.a — mandatory. Where to play him is judged before costs are paid
    // (R355.2 precedes R356), so the battlefield of the unit being killed is
    // still one where you have units, which is [Ambush]'s permission
    // (R822.1.d) and the card's own "to its battlefield".
    additionalCost({ kind: "chosen", does: "kill", from: { type: "unit", controller: "friendly", anyTag: GARDEN }, count: 1 }, false),
  ],
};

export const starhound: CardInstance = {
  id: "starhound",
  name: "Starhound",
  tags: ["Dog", "Mount Targon"],
  text: "When you play me, return a Bird, Cat, Dog, or Poro from your trash to your hand.",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: playedMe, effect: { op: "returnFromTrash", count: 1, tags: GARDEN } }],
};

export const ultrasoftPoro: CardInstance = {
  id: "ultrasoft-poro",
  name: "Ultrasoft Poro",
  tags: ["Poro", "Freljord"],
  text: "Exhaust: Play two 1 [M] Bird unit tokens with [Deflect]. Use this ability only while I'm at a battlefield.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["order"],
  keywords: [],
  // R184.2 — no location is named, so each Bird is played where a unit may
  // be (R355.2): your base or a battlefield you control, chosen per token.
  abilities: [{ ...activated([exhaustSelf], { op: "createTokensAtChosen", token: "bird", count: 2 }), when: { kind: "sourceAtBattlefield" } }],
};

export const enthrallingProtector: CardInstance = {
  id: "enthralling-protector",
  name: "Enthralling Protector",
  tags: ["Fae", "Ionia"],
  text: "[Hunt] Spend 2 XP: [Buff] me.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: ["hunt"],
  abilities: [activated([{ kind: "spendXP", amount: 2 }], onSource(buff(0)))],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const diviningShells: CardInstance = {
  id: "divining-shells",
  name: "Divining Shells",
  text: "[Vision] [Action][>] Kill this, Exhaust: Give a unit +2 [M] this turn.",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: ["vision"],
  abilities: [
    {
      // R357.2 — exhaust first; there is nothing to exhaust once it is dead.
      ...activated([exhaustSelf, { kind: "killSelf" }], modifyMight(2, "thisTurn"), "action"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const shardOfUndoing: CardInstance = {
  id: "shard-of-undoing",
  name: "Shard of Undoing",
  text: "The first time a friendly unit dies during your Beginning Phase each turn, each opponent must kill one of their units.",
  type: "gear",
  cost: cost(6),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "friendly", cardType: "unit" },
      // R383.3.e — "the first time … each turn": counted only when it fires,
      // so a death outside the Beginning Phase does not use it up.
      requires: { kind: "yourBeginningPhase" },
      oncePerTurn: true,
      effect: eachKillsOne("eachOpponent"),
    },
  ],
};

export const shepherdsHeirloom: CardInstance = {
  id: "shepherds-heirloom",
  name: "Shepherd's Heirloom",
  tags: ["Equipment"],
  text: "When you play this, gain 1 XP. [Equip] Spend 1 XP (+2 [M])",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: [],
  attachment: { mightBonus: 2 },
  abilities: [
    { kind: "triggered", trigger: playedMe, effect: gainXP(1) },
    // R818.1.c.2 — "[Cost]: Attach this to a unit you control."
    { ...activated([{ kind: "spendXP", amount: 1 }], attachSelf(0)), targeting: { filters: [{ type: "unit", controller: "friendly" }] } },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const heroicCharge: CardInstance = {
  id: "heroic-charge",
  name: "Heroic Charge",
  text: "[Action] Give a friendly unit +1 [M] this turn and [Stun] an enemy unit at its location.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], seq(modifyMight(1, "thisTurn", {}, 0), stun(1)), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy", sameLocationAs: 0 }] },
    },
  ],
};

export const sacrifice: CardInstance = {
  id: "sacrifice",
  name: "Sacrifice",
  text: "[Reaction] As an additional cost to play this, kill a friendly [Mighty] unit. Draw 2 and channel 1 rune exhausted.",
  type: "spell",
  cost: cost(1),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    // R708 — Mighty is 5+ Might. R356.2.a — mandatory.
    additionalCost({ kind: "chosen", does: "kill", from: { type: "unit", controller: "friendly", minMight: 5 }, count: 1 }, false),
    activated([], seq(draw(2), channel(1, { exhausted: true })), "reaction"),
  ],
};

export const soulHarvest: CardInstance = {
  id: "soul-harvest",
  name: "Soul Harvest",
  text: "Kill a unit at a battlefield with 3 [M] or less.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit", location: "battlefield", maxMight: 3 }] } }],
};

export const tacticalRetreat: CardInstance = {
  id: "tactical-retreat",
  name: "Tactical Retreat",
  text: "[Reaction] Choose a friendly unit. The next time it would die this turn, heal it, exhaust it, and recall it instead.",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    {
      // R369 — a replacement granted to the unit for the turn (Highlander's).
      ...activated([], { op: "grantDeathShield", targetIndex: 0, instead: seq(heal(0), exhaust(0), recall(0)) }, "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const theRuination: CardInstance = {
  id: "the-ruination",
  name: "The Ruination",
  text: "Kill all units.",
  type: "spell",
  cost: cost(9, "order", 3),
  domains: ["order"],
  keywords: [],
  abilities: [activated([], { op: "killAllUnits" })],
};

export const undyingLoyalty: CardInstance = {
  id: "undying-loyalty",
  name: "Undying Loyalty",
  text: "This costs [2] less if you choose a Bird, Cat, Dog, or Poro. Play a unit with cost no more than [2] and no more than [A] from your trash, ignoring its cost.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [
    // The unit is chosen as the spell is played (R355.5), because the card
    // prices itself by which one it is (mechanic-survey.md).
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "targetTagged", tags: GARDEN, targetIndex: 0 } },
    {
      ...activated([], { op: "playTrashTarget", targetIndex: 0, ignore: "all" }),
      targeting: { filters: [{ type: "trashUnit", maxEnergy: 2, maxPower: 1 }] },
    },
  ],
};
