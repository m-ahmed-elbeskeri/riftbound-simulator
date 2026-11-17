/**
 * Chaos cards from Origins (OGN, and its starter decks OGS) that no built-in
 * deck list uses. Like the Calm sets they live in the collection
 * (`collection.ts`); `tests/chaos-ogn.test.ts` fires every ability here and
 * records it in the ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  channel,
  discard,
  discardCost,
  draw,
  grantKeywordFor,
  modifyMight,
  moveUnit,
  onSource,
  playPermission,
  restrict,
  returnToHand,
  scorePoint,
  seq,
  takeControl,
  ifThen,
} from "../builders.js";
import type { CardInstance, Cost, Domain } from "../state.js";

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

// ---------------------------------------------------------------------------
// Units with keywords only.
// ---------------------------------------------------------------------------

export const mysticPoro: CardInstance = {
  id: "mystic-poro",
  name: "Mystic Poro",
  tags: ["Poro"],
  text: "[Vision]",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["chaos"],
  keywords: ["vision"],
  abilities: [],
};

export const shipyardSkulker: CardInstance = {
  id: "shipyard-skulker",
  name: "Shipyard Skulker",
  tags: ["Pirate", "Bilgewater"],
  text: "",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [],
};

export const saiScout: CardInstance = {
  id: "sai-scout",
  name: "Sai Scout",
  tags: ["Shurima"],
  text: "[Vision] You may play me to an open battlefield.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["chaos"],
  keywords: ["vision"],
  abilities: [playPermission({ kind: "openBattlefield" })],
};

export const missFortuneBuccaneer: CardInstance = {
  id: "miss-fortune-buccaneer",
  name: "Miss Fortune, Buccaneer",
  supertypes: ["champion"],
  tags: ["Pirate", "Miss Fortune", "Bilgewater"],
  text: "You may play me to an open battlefield. Friendly units may be played to open battlefields.",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    playPermission({ kind: "openBattlefield" }),
    { kind: "playPermission", permission: { kind: "openBattlefield" }, forFriendlyUnits: true },
  ],
};

// ---------------------------------------------------------------------------
// Moving.
// ---------------------------------------------------------------------------

export const kaynUnleashed: CardInstance = {
  id: "kayn-unleashed",
  name: "Kayn, Unleashed",
  supertypes: ["champion"],
  tags: ["Kayn", "Ionia"],
  text: "[Ganking] If I have moved twice this turn, I don't take damage.",
  type: "unit",
  cost: cost(6, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: ["ganking"],
  // "I don't take damage" — damage that cannot be dealt (R437.2.a), as
  // Ambessa's is written.
  abilities: [restrict({ what: "beDealtDamage" }, { target: "self" }, { when: "movedAtLeast", amount: 2 })],
};

export const yasuoWindrider: CardInstance = {
  id: "yasuo-windrider",
  name: "Yasuo, Windrider",
  supertypes: ["champion"],
  tags: ["Yasuo", "Ionia"],
  text: "[Ganking] The third time I move in a turn, you score 1 point.",
  type: "unit",
  cost: cost(5, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: ["ganking"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, requires: { kind: "sourceMovesThisTurn", count: 3 }, effect: scorePoint(1) },
  ],
};

export const stealthyPursuer: CardInstance = {
  id: "stealthy-pursuer",
  name: "Stealthy Pursuer",
  tags: ["Shurima"],
  text: "When a friendly unit moves from my location, I may be moved with it.",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // "With it" is read as following it to where it went, just after.
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "friendly", fromSourceLocation: true },
      optional: true,
      targetsSubject: true,
      effect: { op: "moveSourceWithUnit", targetIndex: 0 },
    },
  ],
};

export const maddenedMarauder: CardInstance = {
  id: "maddened-marauder",
  name: "Maddened Marauder",
  tags: ["Pirate", "Bilgewater"],
  text: "[Tank] When you play me, move a unit from a battlefield to its base.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["chaos"],
  keywords: ["tank"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: moveUnit("base", 0),
    },
  ],
};

export const zauniteBouncer: CardInstance = {
  id: "zaunite-bouncer",
  name: "Zaunite Bouncer",
  tags: ["Zaun"],
  text: "When you play me, return another unit at a battlefield to its owner's hand.",
  type: "unit",
  cost: cost(4, "chaos", 2),
  might: 2,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", location: "battlefield", excludeSource: true }] },
      effect: returnToHand(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// The trash.
// ---------------------------------------------------------------------------

export const annieStubborn: CardInstance = {
  id: "annie-stubborn",
  name: "Annie, Stubborn",
  supertypes: ["champion"],
  tags: ["Annie", "Noxus"],
  text: "When you play me, return a spell from your trash to your hand.",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "returnFromTrash", count: 1, cardType: "spell" } }],
};

export const cemeteryAttendant: CardInstance = {
  id: "cemetery-attendant",
  name: "Cemetery Attendant",
  tags: ["Dog", "Shadow Isles"],
  text: "When you play me, return a unit from your trash to your hand.",
  type: "unit",
  cost: cost(3, "chaos", 1),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "returnFromTrash", count: 1, cardType: "unit" } }],
};

export const morbidReturn: CardInstance = {
  id: "morbid-return",
  name: "Morbid Return",
  text: "[Action] Return a unit from your trash to your hand.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [activated([], { op: "returnFromTrash", count: 1, cardType: "unit" }, "action")],
};

export const soulgorger: CardInstance = {
  id: "soulgorger",
  name: "Soulgorger",
  tags: ["Spirit", "Shadow Isles"],
  text: "When you play me, you may play a unit from your trash, ignoring its Energy cost.",
  type: "unit",
  cost: cost(8, "chaos", 2),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, optional: true, effect: { op: "playFromTrash", ignore: "energy" } },
  ],
};

export const superMegaDeathRocket: CardInstance = {
  id: "super-mega-death-rocket",
  name: "Super Mega Death Rocket!",
  supertypes: ["signature"],
  tags: ["Jinx"],
  text: "Deal 5 to a unit. When you conquer, you may discard 1 to return this from your trash to your hand.",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 4, power: {}, anyPower: 1 },
  domains: ["fury", "chaos"],
  keywords: [],
  abilities: [
    { ...activated([], { op: "dealDamage", amount: 5, targetIndex: 0 }), targeting: { filters: [{ type: "unit" }] } },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "controller", method: "conquer" },
      fromTrash: true,
      // R383.3.b — "discard 1 to" is the base cost, paid as the trigger
      // finalizes; R422.1.a: the controller chooses the card (`chooseCost`).
      // R422.3: with an empty hand it cannot be paid, so the trigger is not
      // offered at all.
      optional: true,
      requires: { kind: "handSize", atMost: 99, atLeast: 1 },
      costs: [discardCost()],
      effect: { op: "returnSourceFromTrash" },
    },
  ],
};

// ---------------------------------------------------------------------------
// Hands and discards.
// ---------------------------------------------------------------------------

export const jinxRebel: CardInstance = {
  id: "jinx-rebel",
  name: "Jinx, Rebel",
  supertypes: ["champion"],
  tags: ["Jinx", "Zaun"],
  text: "When you discard one or more cards, ready me and give me +1 [M] this turn.",
  type: "unit",
  cost: cost(5, "chaos", 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // One trigger per discard, however many cards (the harvest fires each
    // ability once per batch of events).
    { kind: "triggered", trigger: { on: "cardDiscarded", subject: "friendly" }, effect: seq({ op: "readySelf" }, onSource(modifyMight(1, "thisTurn"))) },
  ],
};

export const invertTimelines: CardInstance = {
  id: "invert-timelines",
  name: "Invert Timelines",
  text: "Each player discards their hand, then draws 4.",
  type: "spell",
  cost: cost(3, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [activated([], { op: "forEachPlayer", who: "each", each: seq(discard(99, 0), draw(4, 0)) })],
};

export const mindsplitter: CardInstance = {
  id: "mindsplitter",
  name: "Mindsplitter",
  tags: ["Dragon", "Mount Targon"],
  text: "When you play me, choose an opponent. They reveal their hand. Choose a card from it, and they discard that card.",
  type: "unit",
  cost: cost(7, "chaos", 2),
  might: 7,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: { op: "discardFromOpponentHand" } }],
};

export const undercoverAgent: CardInstance = {
  id: "undercover-agent",
  name: "Undercover Agent",
  text: "[Deathknell] — Discard 2, then draw 2.",
  type: "unit",
  cost: cost(5, "chaos", 1),
  might: 5,
  domains: ["chaos"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: seq(discard(2), draw(2)) }],
};

// ---------------------------------------------------------------------------
// Everyone's board.
// ---------------------------------------------------------------------------

export const acceptableLosses: CardInstance = {
  id: "acceptable-losses",
  name: "Acceptable Losses",
  text: "[Action] Each player kills one of their gear.",
  type: "spell",
  cost: cost(1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [activated([], { op: "forEachPlayer", who: "each", each: { op: "killOwnChosen", cardType: "gear", playerIndex: 0 } }, "action")],
};

export const whirlwind: CardInstance = {
  id: "whirlwind",
  name: "Whirlwind",
  text: "Starting with the next player, each player may return a unit to its owner's hand.",
  type: "spell",
  cost: cost(3, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [activated([], { op: "forEachPlayer", who: "each", startNext: true, each: { op: "mayReturnUnit", playerIndex: 0 } })],
};

export const kogMawCaustic: CardInstance = {
  id: "kog-maw-caustic",
  name: "Kog'Maw, Caustic",
  supertypes: ["champion"],
  tags: ["Kog'Maw", "The Void"],
  text: "[Deathknell] — Deal 4 to all units at my battlefield.",
  type: "unit",
  cost: cost(3, "chaos", 1),
  might: 1,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // "My battlefield" is where I died (R323.4): the trigger keeps it.
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "self" },
      effect: { op: "eachUnitHere", effect: { op: "dealDamage", amount: 4, targetIndex: 0 } },
    },
  ],
};

export const tibbers: CardInstance = {
  id: "tibbers",
  name: "Tibbers",
  supertypes: ["signature"],
  tags: ["Annie"],
  text: "When you play me, deal 3 to all units at battlefields.",
  type: "unit",
  // Two pips on a two-domain card: one of each (mechanic-survey.md).
  cost: { energy: 8, power: { fury: 1, chaos: 1 }, anyPower: 0 },
  might: 7,
  domains: ["fury", "chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      effect: { op: "eachUnitHere", atBattlefields: true, effect: { op: "dealDamage", amount: 3, targetIndex: 0 } },
    },
  ],
};

export const bulletTime: CardInstance = {
  id: "bullet-time",
  name: "Bullet Time",
  supertypes: ["signature"],
  tags: ["Miss Fortune"],
  text: "[Action] Pay any amount of [A] to deal that much damage to all enemy units at a battlefield.",
  type: "spell",
  cost: cost(1),
  domains: ["body", "chaos"],
  keywords: ["action"],
  abilities: [
    {
      // The amount is chosen as it resolves, and paid from Power in the pool
      // then by recycling runes (mechanic-survey.md).
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "battlefield" }] },
      effect: { op: "payXDamageAt", battlefieldIndex: 0 },
    },
  ],
};

export const possession: CardInstance = {
  id: "possession",
  name: "Possession",
  text: "[Action] Choose an enemy unit at a battlefield. Take control of it and recall it.",
  type: "spell",
  cost: cost(8, "chaos", 3),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
      effect: takeControl("permanent", { recall: true }),
    },
  ],
};

export const fadingMemories: CardInstance = {
  id: "fading-memories",
  name: "Fading Memories",
  text: "Give a unit at a battlefield or a gear [Temporary].",
  type: "spell",
  cost: cost(4, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: grantKeywordFor("temporary", "permanent"),
      modes: [
        { effect: grantKeywordFor("temporary", "permanent"), targeting: { filters: [{ type: "unit", location: "battlefield" }] } },
        { effect: grantKeywordFor("temporary", "permanent"), targeting: { filters: [{ type: "gear" }] } },
      ],
    },
  ],
};

export const twistedFateGambler: CardInstance = {
  id: "twisted-fate-gambler",
  name: "Twisted Fate, Gambler",
  supertypes: ["champion"],
  tags: ["Twisted Fate", "Bilgewater"],
  text: "When I attack, reveal the top rune of your rune deck, then recycle it. Do one of the following based on its domain: [Fury] — Deal 2 to an enemy unit here and 1 to all other enemy units here. [Mind] — Draw 1. [Order] — Stun an enemy unit.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      // The enemy unit is chosen as the trigger goes on the chain (R355.5),
      // before the rune is known; it is used only for Fury and Order.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true, optional: true }] },
      effect: { op: "fateRune", targetIndex: 0 },
    },
  ],
};

export const nocturneHorrifying: CardInstance = {
  id: "nocturne-horrifying",
  name: "Nocturne, Horrifying",
  supertypes: ["champion"],
  tags: ["Nocturne"],
  text: "[Ganking] As you look at or reveal me from the top of your deck, you may banish me. If you do, you may play me for [A].",
  type: "unit",
  cost: cost(4, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: ["ganking"],
  abilities: [
    {
      // Origins errata (2025-10-28). Watched from the Main Deck: a look or a
      // reveal that names him. "You may banish me" is the optional trigger;
      // "you may play me for [A]" is a one-card permission from Banishment,
      // [A] replacing his cost (R356.1.a), so he is played with all of
      // play's steps (R420.3.b, 2026-10-09) to wherever a unit may go. R370.1.c.1
      // (2026-10-09) makes "as" a replacement applied during the look; it is
      // a trigger here (mechanic-survey.md).
      kind: "triggered",
      trigger: { on: "cardsSeen", subject: "self" },
      fromDeck: true,
      optional: true,
      effect: { op: "banishSourceFromDeckToPlay", alternateCost: { energy: 0, power: {}, anyPower: 1 } },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const packOfWonders: CardInstance = {
  id: "pack-of-wonders",
  name: "Pack of Wonders",
  // Origins errata (2025-10-28): "facedown card" for "[Hidden] card".
  text: "Exhaust: Return another friendly gear, unit, or facedown card to its owner's hand.",
  type: "gear",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      ...activated([{ kind: "exhaustSelf" }], returnToHand(0)),
      targeting: { filters: [{ type: "unit", orType: "gear", orFacedown: true, controller: "friendly", excludeSource: true }] },
    },
  ],
};

export const scrapheap: CardInstance = {
  id: "scrapheap",
  name: "Scrapheap",
  text: "When this is played, discarded, or killed, draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) },
    { kind: "triggered", trigger: { on: "cardDiscarded", subject: "self" }, effect: draw(1) },
    { kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: draw(1) },
  ],
};

export const treasureTrove: CardInstance = {
  id: "treasure-trove",
  name: "Treasure Trove",
  text: "When this leaves the board, draw 1 and channel 1 rune exhausted. [Chaos], Exhaust: Kill this.",
  type: "gear",
  cost: cost(2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // "Leaves the board": dying, and any other way out (Pack of Wonders returning it to hand), as Runeblade Anvil.
    { kind: "triggered", trigger: { on: "leftBoard", subject: "self" }, effect: seq(draw(1), channel(1, { exhausted: true })) },
    activated([{ kind: "pay", cost: cost(0, "chaos", 1) }, { kind: "exhaustSelf" }], onSource({ op: "kill", targetIndex: 0 })),
  ],
};
