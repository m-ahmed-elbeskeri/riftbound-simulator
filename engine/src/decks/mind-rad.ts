/**
 * Collection cards: mind-rad. Mind cards from Radiance (RAD). See
 * runs/card-todo/mind-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/mind-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/mind-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked with that date; the rest from the Core Rules the engine cites.
 */
import {
  activated,
  additionalCost,
  atBattlefield,
  banishTopToPlay,
  chosenCost,
  costAura,
  createToken,
  dealDamage,
  discard,
  draw,
  exhaustSelf,
  modifyMight,
  onSource,
  paidAdditionalCost,
  passive,
  predict,
  ready,
  scorePoint,
  seq,
  setBaseMight,
  showedOff,
  showOff,
  whenIBecomeExhausted,
  withShownOff,
} from "../builders.js";
import type { Effect } from "../abilities.js";
import type { CardInstance, Cost } from "../state.js";
import type { TriggeredAbility } from "../triggers.js";

export type { CardInstance };

/** Energy, and Power pips of Mind (R135.2.e.6.c: a one-domain card's [C]). */
const cost = (energy: number, power = 0): Cost => ({
  energy,
  power: power > 0 ? { mind: power } : {},
  anyPower: 0,
});

/** "When you play me" (R383.4.a). */
const whenPlayed = (effect: Effect, extra: Partial<TriggeredAbility> = {}): TriggeredAbility => ({
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  effect,
  ...extra,
});

/** [Deathknell] (R808.1.c): "When I die, [Effect]". */
const deathknell = (effect: Effect): TriggeredAbility => ({
  kind: "triggered",
  trigger: { on: "permanentKilled", subject: "self" },
  effect,
});

/**
 * Zero Point Inflection's "discard your hand": R423.4 has a player discard as
 * many as possible, so a count no hand can reach discards all of it.
 */
const WHOLE_HAND = Number.MAX_SAFE_INTEGER;

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const fanfare: CardInstance = {
  id: "fanfare",
  name: "Fanfare",
  text: "The next three times you play a unit this turn, draw 1.",
  type: "spell",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R383.1 — "the [Nth] time" is a trigger: one left on the player for the
    // turn, each unit played its own trigger (unit tokens included, R185.2.a),
    // and spent after three.
    activated([], {
      op: "grantPlayerTrigger",
      ability: { kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit" }, effect: draw(1) },
      duration: "thisTurn",
      times: 3,
    }),
  ],
};

export const highNote: CardInstance = {
  id: "high-note",
  name: "High Note",
  text: "[Reaction] Give a unit -[M] this turn equal to the number of exhausted units you control.",
  type: "spell",
  cost: cost(3),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // Counted as the spell resolves (R710).
      effect: { op: "modifyMight", amount: -1, perExhaustedFriendly: true, duration: "thisTurn", targetIndex: 0 },
    },
  ],
};

export const parallelConvergence: CardInstance = {
  id: "parallel-convergence",
  name: "Parallel Convergence",
  text: "As an additional cost to play this, return a friendly unit to its owner's hand. Deal 5 to a unit at a battlefield.",
  type: "spell",
  cost: cost(2, 1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R356.2.a.1 — no "may": mandatory, so with no friendly unit it can't be played.
    additionalCost(chosenCost("returnToHand", { type: "unit", controller: "friendly" }), false),
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: dealDamage(5),
    },
  ],
};

export const improvisedProjectile: CardInstance = {
  id: "improvised-projectile",
  name: "Improvised Projectile",
  text: "[Action] Choose a friendly gear. Deal damage equal to its Energy cost to a unit at a battlefield.",
  type: "spell",
  cost: cost(3, 1),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "gear", controller: "friendly" }, { type: "unit", location: "battlefield" }] },
      // R206 (2026-10-09) — the gear's printed (or copied) Energy cost.
      effect: { op: "dealDamage", amount: 0, targetIndex: 1, energyCostOf: { targetIndex: 0 } },
    },
  ],
};

export const supernova: CardInstance = {
  id: "supernova",
  name: "Supernova",
  text: "Deal 10 to a unit. Draw 2.",
  type: "spell",
  cost: cost(9, 1),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // R359.3.e.5 — an illegal target negates only the damage; the draw stands.
      effect: seq(dealDamage(10), draw(2)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const resourceExtractor: CardInstance = {
  id: "resource-extractor",
  name: "Resource Extractor",
  tags: ["Device"],
  text: "[Deploy] At the end of your turn, if you control this battlefield, play a Gold gear token exhausted.",
  type: "gear",
  cost: cost(1),
  domains: ["mind"],
  keywords: ["deploy"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
      // R383.2.a.1 — the "if" is part of the condition; R190: who controls
      // the battlefield this stands at (R830.1.b.3, 2026-10-09: it stays put).
      requires: { kind: "controlsSourceBattlefield" },
      // R149.2 — a gear token goes to its controller's base; a Gold is made
      // exhausted (R187.5).
      effect: createToken("gold"),
    },
  ],
};

export const gravityField: CardInstance = {
  id: "gravity-field",
  name: "Gravity Field",
  tags: ["Device"],
  text: "[Deploy] Opponents must pay [1][A] to move one or more units to this battlefield. [Deathknell][>] Draw 1.",
  type: "gear",
  cost: cost(5, 1),
  domains: ["mind"],
  keywords: ["deploy"],
  abilities: [
    // R204.4 (2026-10-09) — an Applied Cost on the Move: once per move there,
    // however many units make it, paid as it happens or the move is not made.
    { kind: "moveTax", cost: { energy: 1, power: {}, anyPower: 1 } },
    deathknell(draw(1)),
  ],
};

export const scrutinizingScope: CardInstance = {
  id: "scrutinizing-scope",
  name: "Scrutinizing Scope",
  text: "[1], Exhaust: Choose an opponent. They guess a card type. Reveal the top card of your Main Deck. If it has that type, recycle it. Otherwise, draw it.",
  type: "gear",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      ...activated([{ kind: "pay", cost: cost(1) }, exhaustSelf], { op: "opponentGuessesTopType", playerIndex: 0 }),
      // "Choose an opponent": forced in a Duel, a real choice with more seats.
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
    },
  ],
};

export const zeroPointInflection: CardInstance = {
  id: "zero-point-inflection",
  name: "Zero Point Inflection",
  text: "When you play a card, draw 2. When you draw 1 or more cards with 9 or more other cards in your hand, discard your hand, kill this, and choose an opponent. They score 1 point.",
  type: "gear",
  cost: cost(9, 2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R185 — a token is no card, so a token played does not draw.
    { kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly" }, effect: draw(2) },
    {
      kind: "triggered",
      // One trigger for the draws of one resolution, however many (R414).
      trigger: { on: "cardDrawn", subject: "friendly", othersInHand: 9 },
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
      // R423.4 — the whole hand; R429 — this gear is killed; then the chosen
      // opponent scores (R470's point, not a conquer or a hold).
      effect: seq(discard(WHOLE_HAND), { op: "killSelf" }, scorePoint(1, 0)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const industriousMechsmith: CardInstance = {
  id: "industrious-mechsmith",
  name: "Industrious Mechsmith",
  tags: ["Zaun"],
  text: "When you play me, play a 3 [M] Mech unit token here.",
  type: "unit",
  cost: cost(4),
  might: 1,
  domains: ["mind"],
  keywords: [],
  // R184.2 — "here": where I stand as this resolves.
  abilities: [whenPlayed(createToken("mech", 1, { to: "sourceLocation" }))],
};

export const mysteriousChronomancer: CardInstance = {
  id: "mysterious-chronomancer",
  name: "Mysterious Chronomancer",
  tags: ["Shurima"],
  text: "When you play me, [Predict 2]. [Disarm 2]",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["mind"],
  // R831 (2026-10-09) — the attack trigger is derived from the keyword.
  keywords: ["disarm"],
  disarm: 2,
  abilities: [whenPlayed(predict(2))],
};

export const strigianOracle: CardInstance = {
  id: "strigian-oracle",
  name: "Strigian Oracle",
  tags: ["Freljord", "Bird"],
  text: "When I become exhausted, [Predict].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  // R414 — entering exhausted is not becoming exhausted.
  abilities: [{ kind: "triggered", trigger: whenIBecomeExhausted, effect: predict(1) }],
};

export const trinketPeddler: CardInstance = {
  id: "trinket-peddler",
  name: "Trinket Peddler",
  tags: ["Bandle City", "Yordle"],
  text: "[Disarm]",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["mind"],
  keywords: ["disarm"],
  abilities: [],
};

export const clangingSentry: CardInstance = {
  id: "clanging-sentry",
  name: "Clanging Sentry",
  tags: ["Piltover", "Mech"],
  text: "Your Mechs have [Disarm].",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["mind"],
  keywords: [],
  abilities: [
    // "Your Mechs" includes me (I am one). R831.2: two Sentries give Disarm 2.
    passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "ability", op: "grantKeyword", keyword: "disarm" }),
  ],
};

export const piltovanGuidebot: CardInstance = {
  id: "piltovan-guidebot",
  name: "Piltovan Guidebot",
  tags: ["Piltover", "Mech"],
  text: "When you play a card, you may have my base Might become equal to that card's Energy cost this turn.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "cardPlayed", subject: "friendly" },
      // R383.3.a — "you may" first: decided as it finalizes.
      optional: true,
      // The played card is named by the condition, not chosen.
      targetsSubject: true,
      // R477.1.a.1 — an assignment to my base Might; R206: its printed cost.
      effect: setBaseMight({ energyCostOf: 0 }, "thisTurn", "source"),
    },
  ],
};

export const riptideMage: CardInstance = {
  id: "riptide-mage",
  name: "Riptide Mage",
  tags: ["Bilgewater"],
  text: "[Accelerate] When you play me, give an enemy unit -3 [M] this turn.",
  type: "unit",
  cost: cost(4, 1),
  might: 3,
  domains: ["mind"],
  keywords: ["accelerate"],
  abilities: [
    whenPlayed(modifyMight(-3, "thisTurn"), { targeting: { filters: [{ type: "unit", controller: "enemy" }] } }),
  ],
};

export const theEmpyrean: CardInstance = {
  id: "the-empyrean",
  name: "The Empyrean",
  tags: ["Ionia", "Dragon"],
  text: "[Show Off] a card. When you play me, if you showed off a card, [Predict] equal to its Power cost, then draw 2.",
  type: "unit",
  cost: cost(8),
  might: 8,
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R832 (2026-10-09) — "a card": a token is not one (R185).
    showOff({ card: true }),
    // R832.1.d.1 — the Power cost noted as it was shown off.
    whenPlayed(seq(withShownOff("power", predict(0)), draw(2)), { requires: showedOff }),
  ],
};

export const ekkoIngenious: CardInstance = {
  id: "ekko-ingenious",
  name: "Ekko, Ingenious",
  supertypes: ["champion"],
  tags: ["Ekko", "Zaun"],
  text: "As an additional cost to play me, return a friendly unit to its owner's hand. [Ganking]",
  type: "unit",
  cost: cost(3),
  might: 4,
  domains: ["mind"],
  keywords: ["ganking"],
  // R356.2.a.1 — mandatory: with no friendly unit to return, I can't be played.
  abilities: [additionalCost(chosenCost("returnToHand", { type: "unit", controller: "friendly" }), false)],
};

export const kaiSaRebel: CardInstance = {
  id: "kai-sa-rebel",
  name: "Kai'Sa, Rebel",
  supertypes: ["champion"],
  tags: ["Kai'Sa", "The Void"],
  text: "[Disarm] While I'm in a showdown, your spells have [Reaction].",
  type: "unit",
  cost: cost(5, 1),
  might: 5,
  domains: ["mind"],
  keywords: ["disarm"],
  abilities: [
    // R813 — [Reaction]: played any time, even with the chain up. "In a
    // showdown" is the one at my battlefield (a combat's included, R344).
    { kind: "timingAura", affects: "friendly", match: { type: "spell" }, keyword: "reaction", when: { kind: "inShowdown", here: true } },
  ],
};

export const seraphineInspiring: CardInstance = {
  id: "seraphine-inspiring",
  name: "Seraphine, Inspiring",
  supertypes: ["champion"],
  tags: ["Seraphine", "Piltover"],
  text: "[Disarm 2] Once each turn, when you exhaust three or more friendly units at the same time, you may draw 1.",
  type: "unit",
  cost: cost(4, 1),
  might: 3,
  domains: ["mind"],
  keywords: ["disarm"],
  disarm: 2,
  abilities: [
    {
      kind: "triggered",
      // One game action exhausting three or more (R144.3's group move, one
      // play's or activation's costs), done by this ability's controller.
      trigger: { on: "exhausted", subject: "friendly", cardType: "unit", atLeast: 3, byYou: true },
      // R383.3.e.
      oncePerTurn: true,
      optional: true,
      effect: draw(1),
    },
  ],
};

export const spiritOfTheForge: CardInstance = {
  id: "spirit-of-the-forge",
  name: "Spirit of the Forge",
  tags: ["Freljord", "Spirit"],
  text: "You may return a friendly gear to its owner's hand as an additional cost to play me. When you play me, if you paid the additional cost, ready me and give me +[M] this turn equal to the Energy cost of the gear you returned.",
  type: "unit",
  cost: cost(6, 1),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    additionalCost(chosenCost("returnToHand", { type: "gear", controller: "friendly" })),
    whenPlayed(
      seq(
        onSource(ready(0)),
        // R206 — the returned gear's printed Energy cost (a token's is 0).
        onSource({ op: "modifyMight", energyCostOfPaid: true, duration: "thisTurn", targetIndex: 0 }),
      ),
      // R383.2.a.1 / R205 — whether the additional cost was paid.
      { requires: paidAdditionalCost },
    ),
  ],
};

export const clocktowerGuardian: CardInstance = {
  id: "clocktower-guardian",
  name: "Clocktower Guardian",
  tags: ["Shurima"],
  text: "When you play me or when I hold, [Predict 3]. [Deathknell][>] Banish the top card of your Main Deck. You may play it, ignoring its Energy cost.",
  type: "unit",
  cost: cost(8, 2),
  might: 8,
  domains: ["mind"],
  keywords: [],
  abilities: [
    whenPlayed(predict(3)),
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: predict(3) },
    // R428 banish, then R356.1.b.2's play "ignoring its Energy cost", made
    // with the next action (the Power is still paid).
    deathknell(banishTopToPlay("now", { ignoreEnergy: true })),
  ],
};

export const oriannaMechanicalMarvel: CardInstance = {
  id: "orianna-mechanical-marvel",
  name: "Orianna, Mechanical Marvel",
  supertypes: ["champion"],
  tags: ["Orianna", "Piltover"],
  text: "Once each turn, while I'm at a battlefield, you may pay [1][A] less to play a gear.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R356.4 — a discount; R135.2.e.5.b: the [A] comes off Domain Power too.
    // "You may": a gear play may pass it up (`declineDiscount`) and keep it
    // for a later gear; the first gear play that takes it spends it.
    costAura({ affects: "friendly", match: { type: "gear" }, reduce: { energy: 1, anyPower: 1 }, when: atBattlefield, oncePerTurn: true, optional: true }),
  ],
};
