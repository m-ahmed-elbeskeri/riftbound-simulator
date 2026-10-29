/**
 * Collection cards: order-rad. Order cards from Radiance (RAD). See
 * runs/card-todo/order-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/order-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/order-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked `(2026-10-09)`; the rest from the 2026-07-16 rules the engine
 * already cites.
 */
import {
  activated,
  additionalCost,
  attachSelf,
  banish,
  buff,
  burn,
  createToken,
  discardCost,
  grantKeywordFor,
  ifThen,
  kill,
  modifyMight,
  moveUnit,
  passive,
  playThisFromTrashFor,
  ready,
  seq,
  setBaseMight,
  showedOff,
  showOff,
  stun,
  whenIBecomeExhausted,
} from "../builders.js";
import type { Ability, AbilityCost, Effect } from "../abilities.js";
import type { TriggeredAbility } from "../triggers.js";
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

/** "you may pay [1] to …": R383.3.b's base cost, following the "you may". */
const payOne: AbilityCost = { kind: "pay", cost: cost(1) };

/** "Play a 1 [M] Recruit unit token to your base" (R187.1, R184.2). */
const recruitToBase: Effect = createToken("recruit", 1, { to: "base" });

/** R808 — "[Deathknell]" is "When I die". */
const deathknell = { on: "permanentKilled", subject: "self" } as const;

/** R383.4.a — a play effect: "When you play me / this". */
const played = { on: "unitPlayed", subject: "self" } as const;

/** R383.4.e — an attack trigger: "When I attack". */
const attacks = { on: "designated", subject: "self", designation: "attacker" } as const;

/**
 * R383.2.c.2 — a trigger watching other objects die cannot evaluate its
 * condition if its own source leaves the board in the same game action
 * (Viktor, Leader is the rule's example). The gate asks it of the board as
 * the condition is checked, after the deaths (R383.2.c).
 */
const stillHere = { kind: "sourceOnBoard" } as const;

// ---------------------------------------------------------------------------
// Commons.
// ---------------------------------------------------------------------------

export const concertPoster: CardInstance = {
  id: "concert-poster",
  name: "Concert Poster",
  tags: ["Device"],
  text: "[Deploy] When you play this or when you conquer here, you may pay [1] to play a 1 [M] Recruit unit token to your base.",
  type: "gear",
  cost: cost(1),
  domains: ["order"],
  // R830.1.b (2026-10-09) — played only to a battlefield, never recalled, and
  // killed when an opponent holds there: all derived from the keyword.
  keywords: ["deploy"],
  abilities: [
    { kind: "triggered", trigger: played, optional: true, costs: [payOne], effect: recruitToBase },
    // "Here" is the battlefield the gear stands at (R830, 2026-10-09).
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      costs: [payOne],
      effect: recruitToBase,
    },
  ],
};

export const forDemacia: CardInstance = {
  id: "for-demacia",
  name: "For Demacia!",
  text: "[Reaction] Choose a battlefield. Give friendly units there [Shield 2] this turn.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    {
      // R355.5 — the battlefield is chosen; the units there are not (R355.5.a:
      // they are reached by criteria), read as the spell resolves.
      ...activated(
        [],
        { op: "eachUnitHere", controller: "friendly", atTargetIndex: 0, effect: grantKeywordFor("shield", "thisTurn", 2) },
        "reaction",
      ),
      targeting: { filters: [{ type: "battlefield" }] },
    },
  ],
};

export const heraldOfTheEmperor: CardInstance = {
  id: "herald-of-the-emperor",
  name: "Herald of the Emperor",
  tags: ["Shurima"],
  text: "When you play me, choose a friendly unit. Its base Might becomes 5 this turn.",
  type: "unit",
  cost: cost(5),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      // "a friendly unit", not "another": the Herald may choose itself.
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      // R477.1.a.1 — "becomes" is the trait layer's assignment; buffs and
      // +/- [M] still apply on top of the new base.
      effect: setBaseMight(5),
    },
  ],
};

export const huntingDog: CardInstance = {
  id: "hunting-dog",
  name: "Hunting Dog",
  tags: ["Demacia", "Dog"],
  text: "[Deathknell] Play a 1 [M] Bird unit token with [Deflect] to your base.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  // R187.7 — the Bird token is a 1 [M] unit with [Deflect] as defined.
  abilities: [{ kind: "triggered", trigger: deathknell, effect: createToken("bird", 1, { to: "base" }) }],
};

export const meticulousRestorationist: CardInstance = {
  id: "meticulous-restorationist",
  name: "Meticulous Restorationist",
  tags: ["Piltover"],
  text: "When you play a card with Energy cost [7] or more, you may play me from your trash for [Order].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // Watches from the trash. The "may" is the permission itself: R356.1.a's
      // play "for [Order]", used with the player's next action or not at all.
      kind: "triggered",
      fromTrash: true,
      trigger: { on: "cardPlayed", subject: "friendly", minEnergy: 7 },
      effect: playThisFromTrashFor(cost(0, "order", 1)),
    },
  ],
};

export const oneTwoPunch: CardInstance = {
  id: "one-two-punch",
  name: "One-Two Punch",
  text: "[Action] [Buff] a friendly unit and [Stun] an enemy unit.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    {
      // R355.5 — two choices, each judged on its own filter.
      ...activated([], seq(buff(0), stun(1)), "action"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy" }] },
    },
  ],
};

export const partyCrasher: CardInstance = {
  id: "party-crasher",
  name: "Party Crasher",
  text: "I cost [1] less for each exhausted unit you control. [Tank]",
  type: "unit",
  cost: cost(9, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: ["tank"],
  // R356.4 — a reduction the card carries about itself, counted as its cost is
  // determined; Energy only, never below zero (R356.6).
  abilities: [{ kind: "costModifier", reduce: { energy: 1 }, perExhaustedUnit: true }],
};

export const protectorsShield: CardInstance = {
  id: "protectors-shield",
  name: "Protector's Shield",
  tags: ["Equipment"],
  text: "[Quick-Draw] [Equip] [1] (+1 [M]) [Tank]",
  type: "gear",
  cost: cost(2, "order", 1),
  domains: ["order"],
  // R819.1.d — [Quick-Draw] carries its [Reaction] and its attach-on-play.
  keywords: ["quickDraw"],
  // R718.3/R718.4 — the Effect Text and Might Bonus the equipped unit has.
  attachment: { mightBonus: 1, keywords: ["tank"] },
  abilities: [equip(cost(1))],
};

// ---------------------------------------------------------------------------
// Uncommons.
// ---------------------------------------------------------------------------

export const burnAway: CardInstance = {
  id: "burn-away",
  name: "Burn Away",
  text: "Banish a unit with 3 [M] or less or a gear. [Burn 2].",
  type: "spell",
  cost: cost(3, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // R427 — a banish, not a kill. A gear has no Might to exceed 3. R440 —
      // [Burn 2] is an instruction of its own: it happens whatever became of
      // the banish (R359.3.e).
      ...activated([], seq(banish(0), burn(2))),
      targeting: { filters: [{ type: "unit", orType: "gear", maxMight: 3 }] },
    },
  ],
};

export const duneDevourer: CardInstance = {
  id: "dune-devourer",
  name: "Dune Devourer",
  tags: ["The Void"],
  text: "You may kill a friendly unit as an additional cost to play me. If you do, I cost [2] less. [Deflect]",
  type: "unit",
  cost: cost(7, "order", 1),
  might: 7,
  domains: ["order"],
  keywords: ["deflect"],
  abilities: [
    // R356.2.b — an optional additional cost; "if you do, I cost [2] less" is
    // R356.4's reduction, earned by the cost itself as it is paid.
    additionalCost({ kind: "chosen", does: "kill", from: { type: "unit", controller: "friendly" }, count: 1, reducePlayCost: { energy: 2 } }),
  ],
};

export const mournfulSpirit: CardInstance = {
  id: "mournful-spirit",
  name: "Mournful Spirit",
  tags: ["Shadow Isles", "Spirit"],
  text: "[Deathknell] You may kill a unit or gear here.",
  type: "unit",
  cost: cost(4),
  might: 1,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: deathknell,
      // R383.3.a — "you may" opens the effect, so it is decided as the
      // ability finalizes. "Here" is where I died (R323.4, R383.2.c.3.b).
      optional: true,
      targeting: { filters: [{ type: "unit", orType: "gear", atEventLocation: true }] },
      effect: kill(0),
    },
  ],
};

export const rousingDisplay: CardInstance = {
  id: "rousing-display",
  name: "Rousing Display",
  text: "[Show Off] a card with Energy cost [7] or more. Play two 1 [M] Recruit unit tokens to your base. If you showed off, play four to your base instead.",
  type: "spell",
  cost: cost(5),
  domains: ["order"],
  keywords: [],
  abilities: [
    activated([], ifThen(showedOff, createToken("recruit", 4, { to: "base" }), createToken("recruit", 2, { to: "base" }))),
    // R832 (2026-10-09) — revealed from hand or picked on the board as this is
    // played; "a card": a token does not answer it.
    showOff({ card: true, minEnergy: 7 }),
  ],
};

export const steadfastOutrider: CardInstance = {
  id: "steadfast-outrider",
  name: "Steadfast Outrider",
  tags: ["Demacia"],
  text: "[Tank] While there are 2 or more other friendly units and/or gear at my battlefield, I have +2 [M].",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["order"],
  keywords: ["tank"],
  abilities: [
    // "At my battlefield": never in a base. A [Deploy] gear there, or an
    // Equipment on a unit there, is a gear there (R718.5.a).
    passive(
      { target: "self" },
      { layer: "arithmetic", op: "addMight", amount: 2 },
      { when: "friendlyHere", cardTypes: ["unit", "gear"], atLeast: 2, atBattlefield: true },
    ),
  ],
};

export const trifarianCaptain: CardInstance = {
  id: "trifarian-captain",
  name: "Trifarian Captain",
  tags: ["Noxus", "Trifarian"],
  text: "When you play me, look at the top 4 cards of your Main Deck. You may reveal from among them a unit or gear with Energy cost no more than [3] and with Power cost no more than [A] and draw it. Recycle the rest.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      // R383.3.a.3 — this "you may" is decided on resolution. R711 — the
      // costs are read as printed; [A] is one Power pip of any Domain.
      effect: { op: "lookAtTop", count: 4, keep: 1, optional: true, onlyType: "unit", orType: "gear", maxEnergy: 3, maxPower: 1 },
    },
  ],
};

// ---------------------------------------------------------------------------
// Rares.
// ---------------------------------------------------------------------------

export const battlefieldArmorer: CardInstance = {
  id: "battlefield-armorer",
  name: "Battlefield Armorer",
  tags: ["Demacia"],
  text: "When a friendly gear at a battlefield dies, you may pay [1] to return it to its owner's hand.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R323.4 — where it stood as it died is noted on the death.
      trigger: { on: "permanentKilled", subject: "friendly", cardType: "gear", atBattlefield: true },
      requires: stillHere,
      // "a friendly gear … it": each death is its own trigger, about that gear.
      eachEvent: true,
      targetsSubject: true,
      optional: true,
      costs: [payOne],
      // R56 — from its owner's trash to its owner's hand. A token is in no
      // trash (R186.1), so nothing returns.
      effect: { op: "returnTargetFromTrash", targetIndex: 0 },
    },
  ],
};

export const demacianIlluminators: CardInstance = {
  id: "demacian-illuminators",
  name: "Demacian Illuminators",
  tags: ["Demacia"],
  text: "When one or more friendly units die, [Buff] a friendly unit.",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // "One or more": once for the deaths of one game action, however many.
      trigger: { on: "permanentKilled", subject: "friendly", cardType: "unit" },
      requires: stillHere,
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
  ],
};

export const heimerdingerAcademyInstructor: CardInstance = champion({
  id: "heimerdinger-academy-instructor",
  name: "Heimerdinger, Academy Instructor",
  tags: ["Heimerdinger", "Piltover", "Yordle"],
  text: "If you would play a unit token to a location while I'm at a battlefield, you may play a 3 [M] Mech unit token to that same location instead.",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  // R369 — a replacement on his controller's unit token plays, asked of each
  // token (R371.2.b, R185.2.a); R187.4's Mech is what is played instead, and
  // it inherits what the effect did to the replaced play ("ready", "give it
  // [Temporary]", R375).
  abilities: [{ kind: "tokenSwap", token: "mech", atBattlefield: true }],
});

export const jarvanIvRoyalHeir: CardInstance = champion({
  id: "jarvan-iv-royal-heir",
  name: "Jarvan IV, Royal Heir",
  tags: ["Jarvan IV", "Demacia"],
  text: "[Assault] [Tank] When I attack, you may move a unit you control to my battlefield.",
  cost: cost(7, "order", 1),
  might: 7,
  domains: ["order"],
  keywords: ["assault", "tank"],
  abilities: [
    {
      kind: "triggered",
      trigger: attacks,
      optional: true,
      // R420 — a move by an effect, from anywhere to my battlefield; one
      // already standing there has nowhere to move to (R446.1).
      targeting: { filters: [{ type: "unit", controller: "friendly", awayFromSource: true }] },
      effect: moveUnit("sourceLocation", 0),
    },
  ],
});

export const raucousAnthem: CardInstance = {
  id: "raucous-anthem",
  name: "Raucous Anthem",
  text: "Ready your units and give them +3 [M] this turn.",
  type: "spell",
  cost: cost(7, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [
    // Every unit its controller controls as it resolves, wherever it stands;
    // nothing is chosen (R355.5.a).
    activated([], { op: "eachUnitHere", anywhere: true, controller: "friendly", effect: seq(ready(0), modifyMight(3, "thisTurn")) }),
  ],
};

export const rememberTheFallen: CardInstance = {
  id: "remember-the-fallen",
  name: "Remember the Fallen",
  text: "Play up to 3 units and/or gear from your trash, each with Energy cost no more than [3] and Power cost no more than [A], ignoring their costs.",
  type: "spell",
  cost: cost(8, "order", 2),
  domains: ["order"],
  keywords: [],
  abilities: [
    // R419.3 — played as this resolves, one after another, each chosen from
    // the trash as it then stands (R355.17); R356.1.b.1 — "ignoring their
    // costs". R355.13 — "up to" lets the player stop at any point.
    activated([], { op: "playFromTrash", orType: "gear", maxEnergy: 3, maxPower: 1, ignore: "all", count: 3, upTo: true }),
  ],
};

// ---------------------------------------------------------------------------
// Epics.
// ---------------------------------------------------------------------------

export const docksideLockUp: CardInstance = {
  id: "dockside-lock-up",
  name: "Dockside Lock-Up",
  tags: ["Device"],
  text: "[Deploy] When you play this, banish a unit here. When you hold here, kill this to play the banished card, ignoring its cost. (Tokens aren't cards.)",
  type: "gear",
  cost: cost(6, "order", 2),
  domains: ["order"],
  keywords: ["deploy"],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      // Either side's unit at the battlefield it was played to.
      targeting: { filters: [{ type: "unit", atSource: true }] },
      effect: { op: "banishWithSource", targetIndex: 0 },
    },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      // R383.3.b — "kill this" opens the effect, so it is the base cost, paid
      // as the ability finalizes (R383.3.b.1). The banished card is noted as it
      // triggers (R383.2.c.3.b), before the cost takes this off the board.
      costs: [{ kind: "killSelf" }],
      targetsBanishedWith: true,
      // R419.3 — played by this ability's controller, whoever owns it (R56).
      effect: { op: "playBanishedTarget", targetIndex: 0 },
    },
  ],
};

/** Mordekaiser, Dominating — "you may discard 1 to kill a unit or gear". */
const discardToKill = (trigger: TriggeredAbility["trigger"]): TriggeredAbility => ({
  kind: "triggered",
  trigger,
  // R383.3.b — "discard 1" follows the "you may": the base cost (R422.3).
  optional: true,
  costs: [discardCost(1)],
  targeting: { filters: [{ type: "unit", orType: "gear" }] },
  effect: kill(0),
});

export const mordekaiserDominating: CardInstance = champion({
  id: "mordekaiser-dominating",
  name: "Mordekaiser, Dominating",
  tags: ["Mordekaiser", "Noxus", "Spirit"],
  text: "When you play me or when I attack, you may discard 1 to kill a unit or gear.",
  cost: cost(9, "order", 2),
  might: 8,
  domains: ["order"],
  keywords: [],
  abilities: [discardToKill(played), discardToKill(attacks)],
});

export const seraphineNotAlone: CardInstance = champion({
  id: "seraphine-not-alone",
  name: "Seraphine, Not Alone",
  tags: ["Seraphine", "Piltover"],
  text: "When you play me or when I become exhausted, play a 1 [M] Recruit unit token to your base. I have +1 [M] for each other exhausted unit you control.",
  cost: cost(5, "order", 1),
  might: 1,
  domains: ["order"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: played, effect: recruitToBase },
    // R414 — becoming exhausted; entering exhausted is not (R359.2.c).
    { kind: "triggered", trigger: whenIBecomeExhausted, effect: recruitToBase },
    passive(
      { target: "self" },
      {
        layer: "arithmetic",
        op: "addMightPer",
        amount: 1,
        count: { controller: "friendly", cardType: "unit", exhausted: true, excludeSelf: true },
      },
    ),
  ],
});
