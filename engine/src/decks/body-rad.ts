/**
 * Collection cards: body-rad. Body cards from Radiance (RAD). See
 * runs/card-todo/body-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/body-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/body-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked `(2026-10-09)`; the rest from the 2026-07-16 rules the engine
 * already cites.
 */
import {
  activated,
  addPower,
  additionalCost,
  buff,
  channel,
  dealDamage,
  dealMightDamage,
  draw,
  entersReady,
  exhaustSelf,
  forEachPlayer,
  ifThen,
  kill,
  modifyMight,
  onSource,
  passive,
  playedFrom,
  ready,
  restrictPlayer,
  seq,
  showedOff,
  showOff,
  withShownOff,
  attachSelf,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

const champion = (card: Omit<CardInstance, "type" | "supertypes">): CardInstance => ({
  ...card,
  type: "unit",
  supertypes: ["champion"],
});

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

/** R426 — "[Buff] a friendly unit": chosen as the trigger finalizes (R355.5). */
const buffAFriendlyUnit = {
  targeting: { filters: [{ type: "unit" as const, controller: "friendly" as const }] },
  effect: buff(0),
};

// ---------------------------------------------------------------------------
// Commons.
// ---------------------------------------------------------------------------

export const holdEm: CardInstance = {
  id: "hold-em",
  name: "Hold 'Em",
  text: "[Action] This costs [2] less if you've played a unit or gear to a battlefield this turn. Give a unit +3 [M] this turn.",
  type: "spell",
  cost: cost(3),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    { ...activated([], modifyMight(3, "thisTurn"), "action"), targeting: { filters: [{ type: "unit" }] } },
    // R356.4 — a reduction the card carries about itself, asked as its cost
    // is determined. "Played … to a battlefield" is the play's own place,
    // noted as it happened (a token played there counts, R185.2.a).
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "playedToBattlefieldThisTurn" } },
  ],
};

export const nazumanNtofo: CardInstance = {
  id: "nazuman-ntofo",
  name: "Nazuman Ntofo",
  tags: ["Equipment"],
  text: "[Equip] [1] [Shield 2]",
  type: "gear",
  cost: cost(1),
  domains: ["body"],
  keywords: [],
  // R718.3 — the Effect Text the unit it is attached to has; no Might Bonus.
  attachment: {
    mightBonus: 0,
    abilities: [passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "shield", value: 2 })],
  },
  abilities: [equip(cost(1))],
};

export const overloadedTraveler: CardInstance = {
  id: "overloaded-traveler",
  name: "Overloaded Traveler",
  tags: ["Bandle City", "Yordle"],
  text: "While there's a friendly gear with [Deploy] at my battlefield, I have +1 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: [],
  abilities: [
    // R830.3 (2026-10-09) — having [Deploy] is a characteristic other effects
    // check. "At my battlefield": never in a base.
    passive(
      { target: "self" },
      { layer: "arithmetic", op: "addMight", amount: 1 },
      { when: "friendlyHere", cardTypes: ["gear"], atLeast: 1, withKeyword: "deploy", atBattlefield: true },
    ),
  ],
};

export const pillagedArmory: CardInstance = {
  id: "pillaged-armory",
  name: "Pillaged Armory",
  tags: ["Device"],
  text: "[Deploy] When you play this or when you conquer here, [Buff] a friendly unit.",
  type: "gear",
  cost: cost(1),
  domains: ["body"],
  // R830.1.b (2026-10-09) — played only to a battlefield, never recalled, and
  // killed when an opponent holds there: all derived from the keyword.
  keywords: ["deploy"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, ...buffAFriendlyUnit },
    // "Here" is the battlefield the gear stands at (R471.2: a score ability
    // triggers at the battlefield that scored).
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, ...buffAFriendlyUnit },
  ],
};

export const ravingWitness: CardInstance = {
  id: "raving-witness",
  name: "Raving Witness",
  tags: ["Freljord"],
  text: "When I move, reveal the top card of your Main Deck. If it's [Mighty], draw it. Otherwise, recycle it.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      // R424 reveal; R708's Mighty read off the printed card (R711), since it
      // is still in the Main Deck; otherwise R416.1's recycle to the bottom.
      effect: { op: "revealTopDrawIf", cardType: "unit", mighty: true },
    },
  ],
};

export const skystrikeSquadron: CardInstance = {
  id: "skystrike-squadron",
  name: "Skystrike Squadron",
  tags: ["Demacia", "Elite", "Bird"],
  text: "You may return a friendly gear to its owner's hand as an additional cost to play me. If you do, I cost [2] less. [Deflect]",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [
    // R356.2.b — optional, chosen as the card is played (R355.1); "If you
    // do" is the cost's own reduction, earned only by a gear actually named.
    additionalCost({
      kind: "chosen",
      does: "returnToHand",
      from: { type: "gear", controller: "friendly" },
      count: 1,
      reducePlayCost: { energy: 2 },
    }),
  ],
};

export const sneakyZeebles: CardInstance = {
  id: "sneaky-zeebles",
  name: "Sneaky Zeebles",
  tags: ["Mount Targon"],
  text: "When I conquer, [Add] [A].",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      // R163.2.b — [A] is Power of any domain. R430.2 (2026-10-09): an Add
      // trigger resolves as it triggers, never waiting on the chain, so it
      // can't be reacted to (`resolveAddsAtOnce`, tasks.ts).
      effect: addPower("any", 1),
    },
  ],
};

export const wrathOfTheFreljord: CardInstance = {
  id: "wrath-of-the-freljord",
  name: "Wrath of the Freljord",
  tags: ["Freljord", "Spirit"],
  text: "I enter ready. [Shield 3]",
  type: "unit",
  cost: cost(9),
  might: 7,
  domains: ["body"],
  keywords: ["shield"],
  shield: 3,
  // R369.3 — how it enters, a replacement rather than a trigger.
  abilities: [entersReady()],
};

// ---------------------------------------------------------------------------
// Uncommons.
// ---------------------------------------------------------------------------

export const armoredTusker: CardInstance = {
  id: "armored-tusker",
  name: "Armored Tusker",
  tags: ["Noxus"],
  text: "[Shield 3] [Tank] When I move, you may deal damage equal to my [Shield] to a unit at a battlefield.",
  type: "unit",
  cost: cost(6, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: ["shield", "tank"],
  shield: 3,
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      optional: true,
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      // R814.1.b.2 — "my [Shield]" is the Shield Value, R814.2's sum, as it
      // resolves; not the +[M] it gives, which only a defender gets.
      effect: { op: "dealDamage", amount: 0, targetIndex: 0, shieldOfSource: true },
    },
  ],
};

export const avalanche: CardInstance = {
  id: "avalanche",
  name: "Avalanche",
  text: "Deal 3 to all units in bases.",
  type: "spell",
  cost: cost(5, "body", 2),
  domains: ["body"],
  keywords: [],
  // R355.5.a — "all units" chooses nothing, so no unit is a target; every
  // player's base (R198).
  abilities: [activated([], { op: "eachUnitHere", inBases: true, effect: dealDamage(3, 0) })],
};

export const bloodscentSwarm: CardInstance = {
  id: "bloodscent-swarm",
  name: "Bloodscent Swarm",
  tags: ["Shurima"],
  text: "I cost [2] less for each battlefield you've conquered this turn.",
  type: "unit",
  cost: cost(8, "body", 2),
  might: 8,
  domains: ["body"],
  keywords: [],
  // R356.4 — counted as the cost is determined; R356.6 floors it at 0.
  abilities: [{ kind: "costModifier", reduce: { energy: 2 }, perConqueredThisTurn: true }],
};

export const elnukHerd: CardInstance = {
  id: "elnuk-herd",
  name: "Elnuk Herd",
  tags: ["Freljord"],
  // The errata wording (radiance-rules-update.md): "a friendly unit", which
  // may be the Herd itself.
  text: "[Hidden] When you play me, give a friendly unit +3 [M] this turn, then recycle me if I was played from face down.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["body"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: seq(
        modifyMight(3, "thisTurn"),
        // R811.1.b's play out of a Facedown Zone, read off the permanent;
        // R416.1 sends the Herd to the bottom of its owner's Main Deck.
        ifThen(playedFrom("facedown"), onSource({ op: "recyclePermanent", targetIndex: 0 })),
      ),
    },
  ],
};

export const primordialRoar: CardInstance = {
  id: "primordial-roar",
  name: "Primordial Roar",
  text: "[Show Off] a unit. If you showed off a unit, deal damage equal to that unit's Might to a unit.",
  type: "spell",
  cost: cost(4, "body", 2),
  domains: ["body"],
  keywords: [],
  abilities: [
    // R832.1.d.1 (2026-10-09) — the Might is the one noted as the unit was
    // shown off, whatever has happened to it since (radiance-rules-update.md).
    {
      ...activated([], ifThen(showedOff, withShownOff("might", dealDamage(0, 0)))),
      targeting: { filters: [{ type: "unit" }] },
    },
    showOff({ type: "unit" }),
  ],
};

export const stalwartGoatherd: CardInstance = {
  id: "stalwart-goatherd",
  name: "Stalwart Goatherd",
  tags: ["Mount Targon"],
  text: "[Shield 2] When you play me, you may kill a gear with Energy cost [4] or less.",
  type: "unit",
  cost: cost(4),
  might: 2,
  domains: ["body"],
  keywords: ["shield"],
  shield: 2,
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      // Printed Energy cost (R711); a token's is 0 (R185.3.a.1).
      targeting: { filters: [{ type: "gear", maxEnergy: 4 }] },
      effect: kill(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Rares.
// ---------------------------------------------------------------------------

export const cataclysm: CardInstance = {
  id: "cataclysm",
  name: "Cataclysm",
  text: "Opponents can't play spells this turn. Move a friendly unit to an occupied enemy battlefield.",
  type: "spell",
  cost: cost(4, "body", 1),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated(
        [],
        seq(
          // Each opponent in turn is appended after the two choices (target 2).
          forEachPlayer(restrictPlayer({ what: "play", match: { type: "spell" } }, "thisTurn", 2), "eachOpponent"),
          // R420 — a move by an effect; arriving contests the battlefield
          // (R190.3.a), so a showdown or combat follows there.
          { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
        ),
      ),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          // R170.11.a — occupied; an opponent controls it. Not where the unit stands.
          { type: "battlefield", occupiedEnemy: true, notLocationOf: 0 },
        ],
      },
    },
  ],
};

export const gravesBlastingThrough = champion({
  id: "graves-blasting-through",
  name: "Graves, Blasting Through",
  tags: ["Graves", "Bilgewater"],
  text: "When I attack or defend, deal damage equal to my Might to all enemy units here. I don't deal combat damage.",
  cost: cost(5, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R464.2.c — no designation named: "attack or defend".
      trigger: { on: "designated", subject: "self" },
      effect: { op: "eachUnitHere", controller: "enemy", effect: dealMightDamage("source") },
    },
    // R465 — he contributes nothing to his side's combat damage, but keeps
    // his own Might against lethal (the shape R423.1.b gives Stunned).
    passive({ target: "self" }, { layer: "ability", op: "silenceCombatDamage" }),
  ],
});

export const kSanteCourageous = champion({
  id: "k-sante-courageous",
  name: "K'Sante, Courageous",
  tags: ["K'Sante", "Shurima"],
  text: "[Accelerate] [Shield 2] When I hold, channel 1 rune.",
  cost: cost(5),
  might: 4,
  domains: ["body"],
  // R805 — [Accelerate]'s [1][C] is read off the keyword (costing.ts).
  keywords: ["accelerate", "shield"],
  shield: 2,
  abilities: [
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: channel(1) },
  ],
});

export const portablePortal: CardInstance = {
  id: "portable-portal",
  name: "Portable Portal",
  tags: ["Device"],
  text: "[Deploy] When you play this, you may pay [Body] to ready a unit here. Friendly units here have [Ganking].",
  type: "gear",
  cost: cost(2),
  domains: ["body"],
  keywords: ["deploy"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      // R383.3.b — "pay [Body] to" is the trigger's base cost.
      costs: [{ kind: "pay", cost: cost(0, "body", 1) }],
      // "Here" is the battlefield it was played to (R830.1.b, 2026-10-09).
      targeting: { filters: [{ type: "unit", atSource: true }] },
      effect: ready(0),
    },
    // R810 — [Ganking] for the units standing with it.
    passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "ganking" }),
  ],
};

export const staunchSurvivor: CardInstance = {
  id: "staunch-survivor",
  name: "Staunch Survivor",
  tags: ["Freljord"],
  text: "[Assault 2] [Shield 2]",
  type: "unit",
  cost: cost(2, "body", 1),
  might: 2,
  domains: ["body"],
  // R807 / R814 — +2 [M] while attacking, +2 [M] while defending.
  keywords: ["assault", "shield"],
  assault: 2,
  shield: 2,
  abilities: [],
};

export const titanicShrine: CardInstance = {
  id: "titanic-shrine",
  name: "Titanic Shrine",
  tags: ["Device"],
  text: "When you play a unit with Might greater than each other unit on the board, exhaust me to draw 1.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit", mightiest: true },
      // R383.3.b — "exhaust me to" is the base cost; R383.3.b.1: unpayable
      // (already exhausted), the ability never reaches the chain.
      costs: [exhaustSelf],
      effect: draw(1),
    },
  ],
};

// ---------------------------------------------------------------------------
// Epics.
// ---------------------------------------------------------------------------

export const evelynnConsuming = champion({
  id: "evelynn-consuming",
  name: "Evelynn, Consuming",
  tags: ["Evelynn", "Demon"],
  text: "[Ambush] When you play a card from face down, ready me and give me +1 [M] this turn.",
  cost: cost(5, "body", 1),
  might: 5,
  domains: ["body"],
  // R822 — played as a [Reaction] to a battlefield where you have units.
  keywords: ["ambush"],
  abilities: [
    {
      kind: "triggered",
      // R811.1.b — a card played out of a Facedown Zone, a unit or a spell.
      trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true },
      targetsSource: true,
      effect: seq(ready(0), modifyMight(1, "thisTurn")),
    },
  ],
});

export const jarvanIvMartialParagon = champion({
  id: "jarvan-iv-martial-paragon",
  name: "Jarvan IV, Martial Paragon",
  tags: ["Jarvan IV", "Demacia"],
  text: "Your gear with [Deploy] have [Action]. When I conquer, if there is a friendly gear with [Deploy] here, channel 1 rune exhausted.",
  cost: cost(4, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    // R806.1.c — [Action] on a permanent card: playable in a showdown while
    // the chain is empty. Read off the printed card in hand (R711).
    passive({ target: "self" }, { layer: "ability", op: "handKeyword", keyword: "action", cardType: "gear", withKeyword: "deploy" }),
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      // R383.2.a.1 — "if …" straight after the condition is part of it.
      requires: { kind: "friendlyHere", cardTypes: ["gear"], withKeyword: "deploy" },
      effect: channel(1, { exhausted: true }),
    },
  ],
});

export const seraphicWyvern: CardInstance = {
  id: "seraphic-wyvern",
  name: "Seraphic Wyvern",
  tags: ["Mount Targon", "Dragon"],
  text: "If you would channel runes, channel that many runes plus 1 exhausted rune instead.",
  type: "unit",
  cost: cost(7),
  might: 7,
  domains: ["body"],
  keywords: [],
  // R369 / R430 — a replacement on its controller's every channel, the
  // Channel Phase's included (`channelRunes`, channel.ts).
  abilities: [passive({ target: "self" }, { layer: "ability", op: "channelExtraExhausted" })],
};
