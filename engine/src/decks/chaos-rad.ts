/**
 * Collection cards: chaos-rad. Chaos cards from Radiance (RAD). See
 * runs/card-todo/chaos-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/chaos-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/chaos-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked with that date; the rest from the Core Rules the engine cites.
 * [Deploy], [Disarm], [Show Off], the Bomb token, "when I become exhausted"
 * and the face-down hooks are the Radiance foundation's (ENGINE-LOG.md).
 */
import {
  activated,
  addPower,
  allOf,
  chosenCost,
  controlsOtherUnits,
  createToken,
  discard,
  draw,
  entersReady,
  exhaustSelf,
  grantKeywordFor,
  ifThen,
  mode,
  modifyMight,
  onSource,
  onYourTurn,
  playedFrom,
  ready,
  returnToHand,
  scorePoint,
  seq,
  setBaseMight,
  showedOff,
  showOff,
  stun,
  whenIBecomeExhausted,
} from "../builders.js";
import type { CardInstance, Cost } from "../state.js";

export type { CardInstance };

/** Energy, and Power pips of Chaos (R135.2.e.6.c: a one-domain card's [C]). */
const cost = (energy: number, power = 0): Cost => ({
  energy,
  power: power > 0 ? { chaos: power } : {},
  anyPower: 0,
});

/** "When I hold" (R471.2): the battlefield this stands at, scored by its controller. */
const whenIHold = { on: "battlefieldScored", subject: "here", method: "hold" } as const;

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

export const sirenOfTheShallows: CardInstance = {
  id: "siren-of-the-shallows",
  name: "Siren of the Shallows",
  text: "[Disarm] [Ganking]",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["chaos"],
  // R831 (2026-10-09) — the attack trigger is derived from the keyword
  // (`abilitiesOf`, layers.ts); a bare [Disarm] is worth 1 (R831.1.c.3).
  keywords: ["disarm", "ganking"],
  abilities: [],
};

export const disposalExpert: CardInstance = {
  id: "disposal-expert",
  name: "Disposal Expert",
  tags: ["Bandle City", "Yordle"],
  text: "I enter ready if you control no other units. [Disarm 2]",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["chaos"],
  keywords: ["disarm"],
  disarm: 2,
  // R369.3 — a conditional "I enter ready", read as it enters: no unit of
  // its controller's on the board but itself.
  abilities: [entersReady({ kind: "not", of: controlsOtherUnits(1) })],
};

// ---------------------------------------------------------------------------
// Bombs and gear with [Deploy].
// ---------------------------------------------------------------------------

export const explosimian: CardInstance = {
  id: "explosimian",
  name: "Explosimian",
  tags: ["Zaun"],
  text: "When I hold, play three Bomb gear tokens to a single battlefield.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  // R187.12 (2026-10-09) — "to a single battlefield": one choice of place
  // for all three, any battlefield (R830.1.b.1).
  abilities: [{ kind: "triggered", trigger: whenIHold, effect: createToken("bomb", 3, { together: true }) }],
};

export const satchelCharge: CardInstance = {
  id: "satchel-charge",
  name: "Satchel Charge",
  text: "[Action] Move a friendly unit, then play a Bomb gear token to a battlefield.",
  type: "spell",
  cost: cost(3, 1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
          // R830.1.b (2026-10-09) — the Bomb's battlefield is any of them,
          // chosen as it is played.
          createToken("bomb"),
        ),
        "action",
      ),
      // R446.1 — the card names no destination, so it is chosen with the
      // unit (Ride the Wind's shape): a battlefield, or its own base.
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "location", notLocationOf: 0 },
        ],
      },
    },
  ],
};

export const theGoodStuff: CardInstance = {
  id: "the-good-stuff",
  name: "The Good Stuff",
  tags: ["Device"],
  text: "[Deploy] When you play this, discard 1, then draw 3. When you hold here, return this to its owner's hand.",
  type: "gear",
  cost: cost(3, 1),
  domains: ["chaos"],
  keywords: ["deploy"],
  abilities: [
    // R422.4 — with an empty hand nothing is discarded, and the draw happens.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: seq(discard(1), draw(3)) },
    // A gear at a battlefield is "here" (R830, 2026-10-09); R56: its owner's hand.
    { kind: "triggered", trigger: whenIHold, effect: onSource(returnToHand(0)) },
  ],
};

export const bushwhackTrap: CardInstance = {
  id: "bushwhack-trap",
  name: "Bushwhack Trap",
  tags: ["Device"],
  text: "[Deploy] While you or an ally control this battlefield, that player may hide an additional card here.",
  type: "gear",
  cost: cost(1),
  domains: ["chaos"],
  keywords: ["deploy"],
  // R107.3.b.1 (2026-10-09) — the Facedown Zone here holds one card more
  // while this one's controller controls the battlefield (`facedownCapacity`,
  // hidden.ts). R107.3.b.2 trashes the excess once it stops (tasks.ts).
  abilities: [{ kind: "facedownCapacity", extra: 1 }],
};

export const ziggsExplosive: CardInstance = {
  id: "ziggs-explosive",
  name: "Ziggs, Explosive",
  supertypes: ["champion"],
  tags: ["Ziggs", "Zaun", "Yordle"],
  text: "[1], Exhaust: Play a Bomb gear token to a battlefield. When I defend, you may kill a friendly gear to give me +2 [M] this turn.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    activated([{ kind: "pay", cost: cost(1) }, exhaustSelf], createToken("bomb")),
    {
      // R383.3.b — "kill a friendly gear to" after the "you may" is the
      // trigger's base cost, chosen and paid as it finalizes.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "defender" },
      optional: true,
      costs: [chosenCost("kill", { type: "gear", controller: "friendly" })],
      effect: onSource(modifyMight(2, "thisTurn")),
    },
  ],
};

export const mechanicalBandit: CardInstance = {
  id: "mechanical-bandit",
  name: "Mechanical Bandit",
  tags: ["Device"],
  text: "At the start of your Beginning Phase, each player reveals the top card of their Main Deck. If you revealed a card with the lowest Energy cost, draw it. Recycle the rest.",
  type: "gear",
  cost: cost(4, 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      effect: { op: "revealTopsLowestDraws" },
    },
  ],
};

// ---------------------------------------------------------------------------
// [Hidden].
// ---------------------------------------------------------------------------

export const momentaryCompanion: CardInstance = {
  id: "momentary-companion",
  name: "Momentary Companion",
  tags: ["Shadow Isles", "Demon"],
  text: "[Hidden] When you play me, if it's not your turn, give me [Temporary].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      // R383.2.a.1 — the "if" right after the condition gates the trigger.
      // "Give me [Temporary]" names no duration (R477.3.b: unlimited).
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "not", of: onYourTurn },
      targetsSource: true,
      effect: grantKeywordFor("temporary", "permanent"),
    },
  ],
};

export const theWatersWage: CardInstance = {
  id: "the-waters-wage",
  name: "The Waters' Wage",
  text: "[Hidden] Play a Gold gear token exhausted. If it's your turn and you played this from face down, play three ready Gold gear tokens instead.",
  type: "spell",
  cost: cost(1),
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    activated(
      [],
      // R187.5 — a Gold token enters exhausted unless told otherwise
      // (R184.1); "instead" replaces the one with the three.
      ifThen(allOf(onYourTurn, playedFrom("facedown")), createToken("gold", 3, { ready: true }), createToken("gold")),
    ),
  ],
};

export const demonShade: CardInstance = {
  id: "demon-shade",
  name: "Demon Shade",
  text: "[Hidden] Choose a friendly unit, then choose one: Move it to an open battlefield. / Give it [Ganking] this turn if there are no open battlefields.",
  type: "spell",
  cost: cost(3),
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
      // R820.2 — the arm is one of the play's choices; each arm chooses the
      // friendly unit as its first target. R170.11.c (2026-10-09): "open" is
      // "unoccupied and uncontrolled".
      modes: [
        mode(
          { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
          { filters: [{ type: "unit", controller: "friendly" }, { type: "battlefield", open: true, unoccupied: true }] },
        ),
        mode(
          // The trailing "if" is part of the instruction, asked as it resolves.
          ifThen({ kind: "noOpenBattlefield" }, grantKeywordFor("ganking", "thisTurn")),
          { filters: [{ type: "unit", controller: "friendly" }] },
        ),
      ],
    },
  ],
};

export const gutterGuardian: CardInstance = {
  id: "gutter-guardian",
  name: "Gutter Guardian",
  tags: ["Zaun"],
  text: "[Hidden] [Show Off] a card with [Hidden]. When you play me, if you showed off, [Add] [A].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    // R832 (2026-10-09). radiance-rules-update.md: a facedown card can't be
    // shown off (R811.5.a: it is not a card with [Hidden]); `showOffChoices`
    // never offers one.
    showOff({ card: true, keyword: "hidden" }),
    // [A] is Power of any domain (R163.2.b's Universal Power).
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, requires: showedOff, effect: addPower("any", 1) },
  ],
};

export const bedevilingStranger: CardInstance = {
  id: "bedeviling-stranger",
  name: "Bedeviling Stranger",
  tags: ["Shadow Isles", "Demon"],
  text: "[Hidden] When you play me, choose a battlefield. If there are 4 or more units there, you may return an enemy unit there to its owner's hand.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      // R355.5 — both choices are made as the trigger finalizes; the enemy
      // unit is optional ("you may", R355.8) and stands at the chosen
      // battlefield. The count is asked as it resolves. Played from face
      // down, both are held to the battlefield it was played to (R811.1.d.3).
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: {
        filters: [
          { type: "battlefield" },
          { type: "unit", controller: "enemy", sameLocationAs: 0, optional: true },
        ],
      },
      effect: ifThen({ kind: "unitsAtTarget", targetIndex: 0, atLeast: 4 }, returnToHand(1)),
    },
  ],
};

export const evelynnInControl: CardInstance = {
  id: "evelynn-in-control",
  name: "Evelynn, In Control",
  supertypes: ["champion"],
  tags: ["Evelynn", "Demon"],
  text: "[Disarm] When I hold, if you control a facedown card here, score 1 point.",
  type: "unit",
  cost: cost(4, 1),
  might: 4,
  domains: ["chaos"],
  keywords: ["disarm"],
  abilities: [
    // R383.2.a.1 — the "if" is part of the trigger condition.
    { kind: "triggered", trigger: whenIHold, requires: { kind: "controlsFacedown", here: true }, effect: scorePoint(1) },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const sirensSong: CardInstance = {
  id: "sirens-song",
  name: "Siren's Song",
  text: "[Reaction] Move an enemy unit that moved this turn.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 }, "reaction"),
      // R446.1 — any destination but where it stands; an enemy unit's base is
      // its controller's (Blast Cone's shape).
      targeting: {
        filters: [
          { type: "unit", controller: "enemy", movedThisTurn: true },
          { type: "location", notLocationOf: 0, anyBase: true },
        ],
      },
    },
  ],
};

export const anOfferYouCantRefuse: CardInstance = {
  id: "an-offer-you-cant-refuse",
  name: "An Offer You Can't Refuse",
  text: "[Action] Kill a gear. Its controller plays a Gold gear token exhausted.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], { op: "kill", targetIndex: 0, controllerThen: createToken("gold") }, "action"),
      targeting: { filters: [{ type: "gear" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Other units.
// ---------------------------------------------------------------------------

export const suaveNegotiator: CardInstance = {
  id: "suave-negotiator",
  name: "Suave Negotiator",
  tags: ["Bilgewater", "Demon"],
  text: "When you play me, choose an opponent. You and that player each draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // R133 — the opponent is a chosen player (target 0).
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
      effect: seq(draw(1), draw(1, 0)),
    },
  ],
};

export const pitilessStalker: CardInstance = {
  id: "pitiless-stalker",
  name: "Pitiless Stalker",
  tags: ["Shadow Isles", "Cat"],
  text: "Exhaust: [Stun] an enemy unit.",
  type: "unit",
  cost: cost(5, 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ ...activated([exhaustSelf], stun(0)), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }],
};

export const recklessInnovator: CardInstance = {
  id: "reckless-innovator",
  name: "Reckless Innovator",
  tags: ["Piltover"],
  text: "[Accelerate] When I become exhausted, choose one: Play a Gold gear token exhausted. / Pay [Chaos] to draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  // R805 — [Accelerate]'s [1][C] is read off the keyword (costing.ts).
  keywords: ["accelerate"],
  abilities: [
    {
      kind: "triggered",
      trigger: whenIBecomeExhausted,
      effect: createToken("gold"),
      // R355.10.c.1 / R383.3.b — "Pay [C] to draw 1" is that arm's cost,
      // paid as the trigger finalizes; unpayable, the arm is not offered.
      modes: [{ effect: createToken("gold") }, { effect: draw(1), costs: [{ kind: "pay", cost: cost(0, 1) }] }],
    },
  ],
};

export const luluWhimsical: CardInstance = {
  id: "lulu-whimsical",
  name: "Lulu, Whimsical",
  supertypes: ["champion"],
  tags: ["Lulu", "Bandle City", "Yordle"],
  text: "When I move, you may have another unit's base Might become 4 this turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // R477.1.a.1 — a trait-layer assignment for the turn; buffs and +/-
      // [M] still apply on top of it.
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      optional: true,
      targeting: { filters: [{ type: "unit", excludeSource: true }] },
      effect: setBaseMight(4),
    },
  ],
};

export const anglerWyrm: CardInstance = {
  id: "angler-wyrm",
  name: "Angler Wyrm",
  tags: ["Bilgewater", "Dragon"],
  text: "[Deflect] Exhaust: Choose an opponent. They must move a unit they control to my battlefield.",
  type: "unit",
  cost: cost(8),
  might: 8,
  domains: ["chaos"],
  keywords: ["deflect"],
  abilities: [
    {
      // The chosen player picks which of their units goes, as it resolves;
      // one already there is no move (R446.1). In a base there is no "my
      // battlefield", and nothing moves.
      ...activated([exhaustSelf], { op: "playerMovesOwnUnit", playerIndex: 0, toSource: true }),
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
    },
  ],
};

export const rivenDeserter: CardInstance = {
  id: "riven-deserter",
  name: "Riven, Deserter",
  supertypes: ["champion"],
  tags: ["Riven", "Noxus"],
  text: "When another friendly unit becomes exhausted, give me +1 [M] this turn. Exhaust a friendly unit: Ready a unit. Use this ability only once each turn.",
  type: "unit",
  cost: cost(5, 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // R414 — one trigger for each other friendly unit that becomes exhausted.
    {
      kind: "triggered",
      trigger: { on: "exhausted", subject: "friendly", other: true, cardType: "unit" },
      effect: onSource(modifyMight(1, "thisTurn")),
    },
    {
      // R414.1.b — the cost names a ready friendly unit (she may name
      // herself); the unit readied is chosen as the ability is played.
      ...activated([chosenCost("exhaust", { type: "unit", controller: "friendly" })], ready(0)),
      targeting: { filters: [{ type: "unit" }] },
      usesPerTurn: 1,
    },
  ],
};

export const transpositionist: CardInstance = {
  id: "transpositionist",
  name: "Transpositionist",
  tags: ["Bilgewater"],
  text: "[Chaos], Exhaust: Return a friendly unit to its owner's hand. You may play a unit with less Might than that unit had, ignoring its cost.",
  type: "unit",
  cost: cost(6),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // R359.3.e.13 — "that unit had" looks back at its Might before it left;
      // radiance-rules-update.md: a return that was replaced reads the unit's
      // current Might (`returnThenPlayWeaker`). R356.1.b.1 — "ignoring its
      // cost"; R420.1.a (2026-10-09) — from the hand or the Champion Zone.
      ...activated([{ kind: "pay", cost: cost(0, 1) }, exhaustSelf], { op: "returnThenPlayWeaker", targetIndex: 0 }),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};
