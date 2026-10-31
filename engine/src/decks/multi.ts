/**
 * Collection cards: multi. The two-domain Signature cards (R103.2.d) that no
 * built-in deck list uses. See runs/card-todo/multi.json for the card list
 * and runs/card-todo/BRIEF.md for how this file is built;
 * `tests/multi.test.ts` fires every ability here and records it in the
 * ledger (`tests/ledger/multi.ts`).
 *
 * Power pips: the card data gives a count, not the pips. One pip on a
 * two-domain card is [A] and two are one of each domain (mechanic-survey.md,
 * "Two-domain Power"); Icathian Rain's three are read as one of each plus [A].
 */
import {
  activated,
  buff,
  counterSpell,
  dealDamage,
  doubleMight,
  draw,
  flow,
  ifThen,
  kill,
  mode,
  modifyMight,
  ready,
  recall,
  repeat,
  seq,
  takeControl,
  delay,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { TriggeredAbility } from "../triggers.js";
import type { CardInstance, Cost } from "../state.js";

const energy = (amount: number): Cost => ({ energy: amount, power: {}, anyPower: 0 });
/** One Power pip on a two-domain card: [A]. */
const anyPip = (amount: number, pips = 1): Cost => ({ energy: amount, power: {}, anyPower: pips });

// ---------------------------------------------------------------------------
// Might.
// ---------------------------------------------------------------------------

export const decisiveStrike: CardInstance = {
  id: "decisive-strike",
  name: "Decisive Strike",
  supertypes: ["signature"],
  tags: ["Garen"],
  text: "[Action] Give friendly units +2 [M] this turn.",
  type: "spell",
  cost: anyPip(5),
  domains: ["body", "order"],
  keywords: ["action"],
  // R355.5.a — "friendly units" is a criterion, not a choice.
  abilities: [activated([], { op: "modifyMightEach", who: "friendly", amount: 2, duration: "thisTurn" }, "action")],
};

export const dangerZone: CardInstance = {
  id: "danger-zone",
  name: "Danger Zone",
  supertypes: ["signature"],
  tags: ["Rumble"],
  text: "[Reaction] [Repeat] [1][A] Give your Mechs +1 [M] this turn.",
  type: "spell",
  cost: anyPip(1),
  domains: ["fury", "mind"],
  keywords: ["reaction"],
  abilities: [
    activated([], { op: "modifyMightEach", who: "friendly", tag: "Mech", amount: 1, duration: "thisTurn" }, "reaction"),
    repeat({ energy: 1, anyPower: 1 }),
  ],
};

export const siphonPower: CardInstance = {
  id: "siphon-power",
  name: "Siphon Power",
  supertypes: ["signature"],
  tags: ["Viktor"],
  text: "[Reaction] Choose a battlefield. Give friendly units there +1 [M] this turn and enemy units there -1 [M] this turn, to a minimum of 1 [M].",
  type: "spell",
  cost: anyPip(2),
  domains: ["mind", "order"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "modifyMightEach", who: "friendly", atTargetIndex: 0, amount: 1, duration: "thisTurn" },
          // R477.3.b — "to a minimum of 1" limits the decrease, applied once.
          { op: "modifyMightEach", who: "enemy", atTargetIndex: 0, amount: -1, duration: "thisTurn", min: 1 },
        ),
        "reaction",
      ),
      targeting: { filters: [{ type: "battlefield" }] },
    },
  ],
};

/** Dominus — the granted "[A][A]: Ready me." */
const readyMe: Ability = activated([{ kind: "pay", cost: anyPip(0, 2) }], { op: "readySelf" });

export const dominus: CardInstance = {
  id: "dominus",
  name: "Dominus",
  supertypes: ["signature"],
  tags: ["Renekton"],
  text: "[Action] This turn, double a unit's Might and give it \"[A][A]: Ready me.\"",
  type: "spell",
  cost: energy(4),
  domains: ["fury", "body"],
  keywords: ["action"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          // R432.1.a — doubling reads current Might and fixes the increase.
          doubleMight("thisTurn"),
          {
            op: "addModifier",
            targetIndex: 0,
            modification: { layer: "ability", op: "grantAbility", ability: readyMe },
            duration: "thisTurn",
          },
        ),
        "action",
      ),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const riposte: CardInstance = {
  id: "riposte",
  name: "Riposte",
  supertypes: ["signature"],
  tags: ["Fiora"],
  text: "[Reaction] Choose a friendly unit and a spell. Counter that spell and give that unit +[M] equal to that spell's Energy cost this turn.",
  type: "spell",
  cost: { energy: 2, power: { body: 1, order: 1 }, anyPower: 0 },
  domains: ["body", "order"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated(
        [],
        seq(counterSpell(1), { op: "modifyMightByCost", targetIndex: 0, otherIndex: 1, duration: "thisTurn" }),
        "reaction",
      ),
      // R355.9.c — a spell cannot choose itself, which the chain search
      // already guarantees: it is not on the chain while choosing.
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "spellOnChain" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Damage and removal.
// ---------------------------------------------------------------------------

export const finalSpark: CardInstance = {
  id: "final-spark",
  name: "Final Spark",
  supertypes: ["signature"],
  tags: ["Lux"],
  text: "[Action] Deal 8 to a unit.",
  type: "spell",
  cost: energy(8),
  domains: ["mind", "order"],
  keywords: ["action"],
  abilities: [{ ...activated([], dealDamage(8), "action"), targeting: { filters: [{ type: "unit" }] } }],
};

// Six "Deal 2 to a unit." lines, each its own choice made as the spell is played.
const rainTargets = Array.from({ length: 6 }, (_, index) =>
  index === 0 ? { type: "unit" as const } : { type: "unit" as const, again: true as const },
);

export const icathianRain: CardInstance = {
  id: "icathian-rain",
  name: "Icathian Rain",
  supertypes: ["signature"],
  tags: ["Kai'Sa"],
  text: "Deal 2 to a unit. Deal 2 to a unit. Deal 2 to a unit. Deal 2 to a unit. Deal 2 to a unit. Deal 2 to a unit.",
  type: "spell",
  cost: { energy: 7, power: { fury: 1, mind: 1 }, anyPower: 1 },
  domains: ["fury", "mind"],
  keywords: [],
  // Six separate instructions, each its own choice; the same unit may answer
  // several (Spiritforged errata and FAQ, 2026-01-14: every target is picked up
  // front, the opponent may react before any of it resolves, and [Deflect] is
  // paid per choice, R735.1.c as revised there). `legalActions` offers a bounded
  // spread of the choices (`spreadTuples`); `applyAction` takes any.
  abilities: [
    {
      ...activated(
        [],
        seq(dealDamage(2, 0), dealDamage(2, 1), dealDamage(2, 2), dealDamage(2, 3), dealDamage(2, 4), dealDamage(2, 5)),
      ),
      targeting: { filters: rainTargets },
    },
  ],
};

export const stormbringer: CardInstance = {
  id: "stormbringer",
  name: "Stormbringer",
  supertypes: ["signature"],
  tags: ["Volibear"],
  text: "Choose a friendly unit in your base. Deal damage equal to its Might to all enemy units at a battlefield, then move your unit there.",
  type: "spell",
  cost: { energy: 6, power: { fury: 1, body: 1 }, anyPower: 0 },
  domains: ["fury", "body"],
  keywords: [],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "dealMightToEnemiesAt", targetIndex: 0, atTargetIndex: 1 },
          // R420 — moved by an effect, which contests the battlefield as any
          // move there does (R190.3.a).
          { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
        ),
      ),
      // R355.10.b — "all enemy units at a battlefield" targets the battlefield.
      targeting: { filters: [{ type: "unit", controller: "friendly", location: "base" }, { type: "battlefield" }] },
    },
  ],
};

/** Noxian Guillotine — the delayed "kill it the next time it takes damage this turn". */
const guillotine: TriggeredAbility = {
  kind: "triggered",
  trigger: { on: "damaged", subject: "self" },
  // "The next time": once, and only this turn (the grant's duration).
  oncePerTurn: true,
  effect: { op: "killSelf" },
};

export const noxianGuillotine: CardInstance = {
  id: "noxian-guillotine",
  name: "Noxian Guillotine",
  supertypes: ["signature"],
  tags: ["Darius"],
  text: "[Action] Choose a unit. Kill it the next time it takes damage this turn. [Legion] - Kill it now instead.",
  type: "spell",
  cost: anyPip(4),
  domains: ["fury", "order"],
  keywords: ["action"],
  abilities: [
    {
      ...activated(
        [],
        // R812 — [Legion] asks whether another card was played this turn.
        ifThen(
          { kind: "legion" },
          kill(0),
          {
            op: "addModifier",
            targetIndex: 0,
            modification: { layer: "ability", op: "grantAbility", ability: guillotine },
            duration: "thisTurn",
          },
        ),
        "action",
      ),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const publicExecution: CardInstance = {
  id: "public-execution",
  name: "Public Execution",
  supertypes: ["signature"],
  tags: ["Ambessa"],
  text: "Choose a friendly unit. Kill an enemy unit with less Might than it. [Flow] [5][A][A]",
  type: "spell",
  cost: anyPip(2),
  domains: ["body", "order"],
  keywords: [],
  abilities: [
    {
      ...activated([], kill(1)),
      // Both chosen as it is played (R355.5); the comparison is asked again as
      // it resolves (R359.3.e.2), so a pumped enemy unit escapes.
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy", lessMightThan: 0 }] },
    },
    flow(anyPip(5, 2)),
  ],
};

export const keepersVerdict: CardInstance = {
  id: "keepers-verdict",
  name: "Keeper's Verdict",
  supertypes: ["signature"],
  tags: ["Poppy"],
  text: "[Action] Choose an enemy unit at a battlefield. Its owner places it on the top or bottom of their Main Deck.",
  type: "spell",
  cost: { energy: 2, power: { body: 1, order: 1 }, anyPower: 0 },
  domains: ["body", "order"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], { op: "toDeckTopOrBottom", targetIndex: 0 }, "action"),
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
    },
  ],
};

export const hostileTakeover: CardInstance = {
  id: "hostile-takeover",
  name: "Hostile Takeover",
  supertypes: ["signature"],
  tags: ["Renata Glasc"],
  text: "[Hidden] Take control of an enemy unit at a battlefield. Ready it. Lose control of that unit and recall it at end of turn.",
  type: "spell",
  cost: { energy: 5, power: { mind: 1, order: 1 }, anyPower: 0 },
  domains: ["mind", "order"],
  keywords: ["hidden"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "takeControl", duration: "thisTurn", targetIndex: 0, contest: true },
          ready(0),
          // R317.1.a — a delayed effect: control is given up first, so R454's
          // recall sends it to its owner's base, not the taker's.
          delay("endOfTurn", seq({ op: "loseControl", targetIndex: 0 }, recall(0))),
        ),
      ),
      targeting: { filters: [{ type: "unit", controller: "enemy", location: "battlefield" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Choose one.
// ---------------------------------------------------------------------------

export const curtainCall: CardInstance = {
  id: "curtain-call",
  name: "Curtain Call",
  supertypes: ["signature"],
  tags: ["Jhin"],
  text: "[Repeat] [1] / [A] / [1][A] Choose one you haven't already chosen - Draw 1. Deal 2 to a unit at a battlefield. Deal 3 to a unit at a base. Give a unit at a battlefield -4 [M] this turn.",
  type: "spell",
  cost: energy(4),
  domains: ["fury", "mind"],
  keywords: [],
  abilities: [
    {
      ...activated([], draw(1)),
      // R820.2 — each execution chooses its own mode, never one already chosen.
      distinctModes: true,
      modes: [
        mode(draw(1)),
        mode(dealDamage(2), { filters: [{ type: "unit", location: "battlefield" }] }),
        mode(dealDamage(3), { filters: [{ type: "unit", location: "base" }] }),
        mode(modifyMight(-4, "thisTurn"), { filters: [{ type: "unit", location: "battlefield" }] }),
      ],
    },
    // R820.1.c.2 — three independent Repeat costs, each paid or not.
    repeat({ energy: 1 }),
    repeat({ anyPower: 1 }),
    repeat({ energy: 1, anyPower: 1 }),
  ],
};

// ---------------------------------------------------------------------------
// Moving and readying.
// ---------------------------------------------------------------------------

export const showstopper: CardInstance = {
  id: "showstopper",
  name: "Showstopper",
  supertypes: ["signature"],
  tags: ["Sett"],
  text: "Buff a friendly unit in your base, then move it to a battlefield.",
  type: "spell",
  cost: anyPip(1),
  domains: ["body", "order"],
  keywords: [],
  abilities: [
    {
      ...activated([], seq(buff(0), { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 })),
      // R355.4 — the destination is chosen as it is played.
      targeting: { filters: [{ type: "unit", controller: "friendly", location: "base" }, { type: "battlefield" }] },
    },
  ],
};

/** Relentless Pursuit — the granted "When I conquer, you may move me to my base." */
const homeAfterConquer: TriggeredAbility = {
  kind: "triggered",
  trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
  optional: true,
  effect: { op: "moveUnit", targetIndex: 0, to: "base" },
  targetsSource: true,
};

export const relentlessPursuit: CardInstance = {
  id: "relentless-pursuit",
  name: "Relentless Pursuit",
  supertypes: ["signature"],
  tags: ["Lucian"],
  text: "[Action] Move a friendly unit. You may attach up to one Equipment with the same controller to it. This turn, that unit has \"When I conquer, you may move me to my base.\"",
  type: "spell",
  cost: anyPip(2),
  domains: ["fury", "body"],
  keywords: ["action"],
  abilities: [
    {
      ...activated(
        [],
        seq(
          { op: "moveUnit", targetIndex: 0, to: "chosenLocation", atTargetIndex: 1 },
          // Declined, the Equipment is `NO_TARGET` and the attach does nothing.
          { op: "attachGear", gearIndex: 2, unitIndex: 0 },
          {
            op: "addModifier",
            targetIndex: 0,
            modification: { layer: "ability", op: "grantAbility", ability: homeAfterConquer },
            duration: "thisTurn",
          },
        ),
        "action",
      ),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly" },
          { type: "location", notLocationOf: 0 },
          // "with the same controller" as the friendly unit: yours.
          { type: "gear", tag: "Equipment", controller: "friendly", optional: true },
        ],
      },
    },
  ],
};

export const accelerationGate: CardInstance = {
  id: "acceleration-gate",
  name: "Acceleration Gate",
  supertypes: ["signature"],
  tags: ["Jayce"],
  text: "Ready up to 4 units, gear, and/or runes.",
  type: "spell",
  cost: anyPip(3),
  domains: ["mind", "body"],
  keywords: [],
  // Picked as it resolves rather than as it is played (mechanic-survey.md).
  abilities: [activated([], { op: "readyUpTo", count: 4 })],
};

export const voidRush: CardInstance = {
  id: "void-rush",
  name: "Void Rush",
  supertypes: ["signature"],
  tags: ["Rek'Sai"],
  text: "Reveal the top 2 cards of your Main Deck. You may banish one, then play it, reducing its cost by [2]. Draw any you didn't banish.",
  type: "spell",
  cost: anyPip(2),
  domains: ["fury", "order"],
  keywords: [],
  // Spiritforged errata (2026-01-14). The card banished rides the same
  // immediate permission Reinforce's does (mechanic-survey.md); the others
  // are drawn, and a banished one left unplayed stays banished.
  abilities: [activated([], { op: "revealBanishPlay", count: 2, reduceEnergy: 2, rest: "draw" })],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const hextechGauntlets: CardInstance = {
  id: "hextech-gauntlets",
  name: "Hextech Gauntlets",
  supertypes: ["signature"],
  tags: ["Vi", "Equipment"],
  text: "[Equip] [3][A]. This ability's Energy cost is reduced by the Might of the unit you choose. (+3 [M]) When I conquer, if you assigned 3 or more excess damage, draw 1.",
  type: "gear",
  cost: energy(3),
  domains: ["fury", "order"],
  keywords: [],
  attachment: {
    mightBonus: 3,
    abilities: [
      {
        // R383.2.a.1 — "if you assigned …" sits right after the condition.
        kind: "triggered",
        trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
        requires: { kind: "excessDamageAtEvent", atLeast: 3 },
        effect: draw(1),
      },
    ],
  },
  abilities: [
    {
      kind: "activated",
      timing: "default",
      // R818.1.b — "[Equip] [cost]": attach this to a unit you control.
      costs: [{ kind: "pay", cost: anyPip(3), lessByMightOfTarget: 0 }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: { op: "attachSelf", targetIndex: 0 },
    },
  ],
};
