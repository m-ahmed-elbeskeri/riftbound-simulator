/**
 * Collection cards: mind-ven. Mind cards from Vengeance (VEN). See
 * runs/card-todo/mind-ven.json for the card list and runs/card-todo/BRIEF.md
 * for how this file is built; `tests/mind-ven.test.ts` fires every ability
 * here and records it in the ledger (`tests/ledger/mind-ven.ts`).
 */
import {
  activated,
  allOf,
  channel,
  chosenCost,
  createToken,
  dealDamage,
  draw,
  empower,
  empowered,
  exhaustSelf,
  flow,
  kill,
  mode,
  modifyMight,
  passive,
  predict,
  ready,
  returnToHand,
  scorePoint,
  seq,
  ifYouDo,
} from "../builders.js";
import type { TargetFilter } from "../decisions.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

export const appliedResearchers: CardInstance = {
  id: "applied-researchers",
  name: "Applied Researchers",
  tags: ["Shurima"],
  text: "[Empower] [3] [Empowered][>] Your spells cost [1][A] less, to a minimum of [1].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    empower(cost(3)),
    // R356.4 — a reduction swept off the board while I'm Empowered. The [A]
    // comes off Domain Power too (R135.2.e.5.b), and the floor is Energy only.
    {
      kind: "costAura",
      affects: "friendly",
      match: { type: "spell" },
      reduce: { energy: 1, anyPower: 1 },
      minimum: { energy: 1 },
      when: { kind: "empowered" },
    },
  ],
};

export const covertInformant: CardInstance = {
  id: "covert-informant",
  name: "Covert Informant",
  tags: ["Noxus"],
  text: "[Empower] [3] [Empowered][>] When I move, draw 1.",
  type: "unit",
  cost: cost(3, "mind", 1),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    empower(cost(3)),
    // R828 — the trigger exists only while I'm Empowered.
    empowered({ kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: draw(1) }),
  ],
};

export const grumpyRockbear: CardInstance = {
  id: "grumpy-rockbear",
  name: "Grumpy Rockbear",
  tags: ["Shurima"],
  text: "[Empower] [12]. This ability costs [1] less for each rune you control. [Empowered][>] I have [Deflect] and [Shield 3].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    empower({ kind: "pay", cost: cost(12), lessPerRune: true }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" }, { when: "empowered" }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "shield", value: 3 }, { when: "empowered" }),
  ],
};

export const hextechFormula: CardInstance = {
  id: "hextech-formula",
  name: "Hextech Formula",
  text: "This enters exhausted. Exhaust: Empower another gear.",
  type: "gear",
  cost: cost(2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R359.2.d — gear enters ready unless something says otherwise.
    { kind: "entryReplacement", exhausted: true },
    {
      kind: "activated",
      timing: "default",
      costs: [exhaustSelf],
      targeting: { filters: [{ type: "gear", excludeSource: true }] },
      // R441.1.c — one already Empowered is left as it is.
      effect: { op: "empower", targetIndex: 0 },
    },
  ],
};

export const questionableTome: CardInstance = {
  id: "questionable-tome",
  name: "Questionable Tome",
  text: "[Empower] Exhaust. Disempower this, [1], Exhaust: Draw 1.",
  type: "gear",
  cost: cost(3),
  domains: ["mind"],
  keywords: [],
  abilities: [
    // R827.1.c.2 — a non-resource Empower cost.
    empower(exhaustSelf),
    // R442.1.a — an unempowered Tome cannot pay "Disempower this".
    activated([{ kind: "disempowerSelf" }, { kind: "pay", cost: cost(1) }, exhaustSelf], draw(1)),
  ],
};

export const shockBlast: CardInstance = {
  id: "shock-blast",
  name: "Shock Blast",
  text: "[Action] This costs [2] less if you control something that's [Empowered]. Deal 4 to a unit at a battlefield.",
  type: "spell",
  cost: cost(3, "mind", 1),
  domains: ["mind"],
  keywords: ["action"],
  abilities: [
    { kind: "costModifier", reduce: { energy: 2 }, when: { kind: "controlsEmpowered" } },
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: dealDamage(4),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear matters.
// ---------------------------------------------------------------------------

const SOMETHING_EXHAUSTED: TargetFilter = {
  type: "unit",
  orType: "gear",
  orLegend: true,
  orRune: true,
  exhausted: true,
  excludeSource: true,
};

export const jayceBrilliantInventor: CardInstance = {
  id: "jayce-brilliant-inventor",
  name: "Jayce, Brilliant Inventor",
  supertypes: ["champion"],
  tags: ["Jayce", "Piltover"],
  text: "When you play me or the first time you play a non-token gear each turn, you may ready something besides me that's exhausted.",
  type: "unit",
  cost: cost(6, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      // "Something" is any Game Object that can be exhausted: a unit, a
      // gear, a rune or a Legend (R107.4.c), either player's.
      targeting: { filters: [SOMETHING_EXHAUSTED] },
      effect: ready(0),
    },
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "gear", nonToken: true },
      // "The first time … each turn": the gear just played is the only
      // non-token gear its controller has played this turn (R812.1.c's list
      // already holds it as its play triggers). One played before I arrived
      // still counts, which is what "the first time" means.
      requires: { kind: "playedTypeThisTurn", cardType: "gear", nonToken: true, exactly: 1 },
      optional: true,
      targeting: { filters: [SOMETHING_EXHAUSTED] },
      effect: ready(0),
    },
  ],
};

export const jayceManOfProgress: CardInstance = {
  id: "jayce-man-of-progress",
  name: "Jayce, Man of Progress",
  supertypes: ["champion"],
  tags: ["Jayce", "Piltover"],
  text: "When you play me, you may kill a friendly gear. If you do, you may play a gear with Energy cost no more than [7] from hand this turn, ignoring its Energy cost.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.3.a — "you may" first: declining kills nothing and grants nothing.
      optional: true,
      targeting: { filters: [{ type: "gear", controller: "friendly" }] },
      // R359.3.e.14.b — "if you do": only a gear that was actually killed.
      effect: ifYouDo(kill(0), {
        op: "grantPlayFromHand",
        cardType: "gear",
        maxEnergy: 7,
        waiveEnergy: true,
        duration: "thisTurn",
      }),
    },
  ],
};

export const patchedPorobot: CardInstance = {
  id: "patched-porobot",
  name: "Patched Porobot",
  tags: ["Mech", "Poro", "Piltover"],
  text: "(I enter exhausted.) When you play me, if you control 3 or more other gear, draw 1.",
  type: "unit",
  // R178 — a unit and a gear (Vendetta FAQ, 2026-08-14: Hwei, Brooding Painter
  // and Swain, Visionary read it as both). The card gallery lists only "unit".
  alsoType: "gear",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.2.a.1 — the "if" is part of the trigger condition. I am a gear
      // too, so "other" leaves me out.
      requires: { kind: "controlsCardType", cardType: "gear", atLeast: 3, other: true },
      effect: draw(1),
    },
  ],
};

export const plazaGuardian: CardInstance = {
  id: "plaza-guardian",
  name: "Plaza Guardian",
  tags: ["Mech", "Piltover"],
  text: "I cost [1] less for each gear you control. [Deflect]",
  type: "unit",
  cost: cost(10),
  might: 8,
  domains: ["mind"],
  keywords: ["deflect"],
  abilities: [{ kind: "costModifier", reduce: { energy: 1 }, perFriendlyGear: true }],
};

export const skyCruiser: CardInstance = {
  id: "sky-cruiser",
  name: "Sky Cruiser",
  tags: ["Piltover"],
  text: "Discard a gear, [1], Exhaust: Deal 4 to a unit at a battlefield.",
  type: "unit",
  cost: cost(4, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      // R422.3 — a discard cost must be payable in full: a gear in hand.
      costs: [{ kind: "chosen", does: "discard", count: 1, handType: "gear" }, { kind: "pay", cost: cost(1) }, exhaustSelf],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: dealDamage(4),
    },
  ],
};

export const bottledConstellation: CardInstance = {
  id: "bottled-constellation",
  name: "Bottled Constellation",
  text: "At the start of your Main Phase, you may kill 3 other friendly units and/or gear to score 1 point.",
  type: "gear",
  cost: cost(10, "mind", 2),
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "main", subject: "controller" },
      optional: true,
      // R383.3.b — "kill 3 other friendly units and/or gear to" is the base
      // cost: three of them, named by the controller and killed as the
      // trigger finalizes (R355.10.c.1: chosen, not targeted). R422.3's
      // rule for a cost holds for every verb: fewer than three and it cannot
      // be paid at all. R357.2.a: a death that is replaced is still paid.
      costs: [chosenCost("kill", { type: "unit", orType: "gear", controller: "friendly", excludeSource: true }, 3)],
      effect: scorePoint(1),
    },
  ],
};

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const ahriInquisitive: CardInstance = {
  id: "ahri-inquisitive",
  name: "Ahri, Inquisitive",
  supertypes: ["champion"],
  tags: ["Ahri", "Ionia"],
  text: "When I attack or defend, give an enemy unit here -2 [M] this turn, to a minimum of 1 [M].",
  type: "unit",
  cost: cost(3, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R464.2.c / R464.2.e — either designation.
      trigger: { on: "designated", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      // R477.3.b — the limitation is applied once and remembered.
      effect: modifyMight(-2, "thisTurn", { min: 1 }),
    },
  ],
};

export const cloudDrake: CardInstance = {
  id: "cloud-drake",
  name: "Cloud Drake",
  tags: ["Dragon", "Demacia"],
  text: "When you play me, draw 1.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) }],
};

export const nasusGuardianOfKnowledge: CardInstance = {
  id: "nasus-guardian-of-knowledge",
  name: "Nasus, Guardian of Knowledge",
  supertypes: ["champion"],
  tags: ["Dog", "Shurima", "Nasus"],
  text: "Once each turn, when an enemy unit here dies, channel 1 rune exhausted.",
  type: "unit",
  cost: cost(5, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "enemy", cardType: "unit", here: true },
      // R383.3.e.
      oncePerTurn: true,
      effect: channel(1, { exhausted: true }),
    },
  ],
};

export const otterpus: CardInstance = {
  id: "otterpus",
  name: "Otterpus",
  tags: ["Bandle City"],
  text: "If a player would score 1 point from conquering or holding during their first or second turn, they draw 1 instead.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["mind"],
  keywords: [],
  // Read by `score` (scoring.ts), which replaces the point with a draw.
  abilities: [passive({ target: "self" }, { layer: "ability", op: "earlyScoreDraws", throughTurn: 2 })],
};

export const swainVisionary: CardInstance = {
  id: "swain-visionary",
  name: "Swain, Visionary",
  supertypes: ["champion"],
  tags: ["Swain", "Noxus", "Demon"],
  text: "[Vision] When I conquer, if you've played a non-token unit, a non-token gear, and a spell this turn, you score 1 point.",
  type: "unit",
  cost: cost(6, "mind", 1),
  might: 6,
  domains: ["mind"],
  keywords: ["vision"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      requires: allOf(
        { kind: "playedTypeThisTurn", cardType: "unit", nonToken: true },
        { kind: "playedTypeThisTurn", cardType: "gear", nonToken: true },
        { kind: "playedTypeThisTurn", cardType: "spell" },
      ),
      effect: scorePoint(1),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const clairvoyance: CardInstance = {
  id: "clairvoyance",
  name: "Clairvoyance",
  text: "[Reaction] [Predict 5]. Draw 2.",
  type: "spell",
  cost: cost(7),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [activated([], seq(predict(5), draw(2)), "reaction")],
};

export const decreeOfInsight: CardInstance = {
  id: "decree-of-insight",
  name: "Decree of Insight",
  text: "[Reaction] Ignore [Deflect] while paying this spell's cost. Give an enemy Body unit -5 [M] this turn.",
  type: "spell",
  cost: cost(1),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [
    // R809.1.c's tax is not added for this spell's own choice.
    { kind: "costModifier", reduce: {}, ignoreDeflect: true },
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "enemy", domain: "body" }] },
      effect: modifyMight(-5, "thisTurn"),
    },
  ],
};

export const iterativeDesign: CardInstance = {
  id: "iterative-design",
  name: "Iterative Design",
  text: "Play a 3 [M] Mech unit token. [Flow] [2][Mind]",
  type: "spell",
  cost: cost(4),
  domains: ["mind"],
  keywords: [],
  abilities: [flow({ energy: 2, power: { mind: 1 } }), activated([], createToken("mech"))],
};

export const mesmerize: CardInstance = {
  id: "mesmerize",
  name: "Mesmerize",
  text: "[Reaction] Choose one — Return a friendly unit to its owner's hand. / Give an enemy unit -2 [M] this turn.",
  type: "spell",
  cost: cost(1, "mind", 1),
  domains: ["mind"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      effect: returnToHand(0),
      modes: [
        mode(returnToHand(0), { filters: [{ type: "unit", controller: "friendly" }] }),
        mode(modifyMight(-2, "thisTurn"), { filters: [{ type: "unit", controller: "enemy" }] }),
      ],
    },
  ],
};
