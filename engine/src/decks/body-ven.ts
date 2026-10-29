/**
 * Collection cards: body-ven. Body cards from Vendetta (VEN) that no built-in
 * deck list uses. See runs/card-todo/body-ven.json for the card list and
 * runs/card-todo/BRIEF.md for how this file is built; `tests/body-ven.test.ts`
 * fires every ability here and records it in the ledger.
 */
import {
  activated,
  attachSelf,
  channel,
  createToken,
  dealMightDamage,
  empower,
  empowered,
  entersReady,
  exhaustSelf,
  ifThen,
  kill,
  modifyMight,
  nearVictory,
  onSource,
  passive,
  restrict,
  seq,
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

/** R828 — "[Empowered][>] I have +N [M]." */
const whileEmpowered = (amount: number): Ability =>
  passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount }, { when: "empowered" });

/** R828 — "[Empowered][>] I have [Keyword]." */
const keywordWhileEmpowered = (keyword: "ganking" | "deflect"): Ability =>
  passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword }, { when: "empowered" });

// ---------------------------------------------------------------------------
// Empower units.
// ---------------------------------------------------------------------------

export const baccaiWitherclaw: CardInstance = {
  id: "baccai-witherclaw",
  name: "Baccai Witherclaw",
  tags: ["Shurima"],
  text: "[Empower] [1][A][A] [Empowered][>] I have +2 [M]. [Empowered][>][>>][Deathknell][>] Channel 2 runes exhausted.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    empower({ energy: 1, anyPower: 2 }),
    whileEmpowered(2),
    // R828.1.b.1 — a Deathknell (R815) the unit has only while Empowered. Its
    // rules text is noted as it dies (R323.4), so it is "when I die while
    // Empowered".
    empowered({ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect: channel(2, { exhausted: true }) }),
  ],
};

export const brutalHunter: CardInstance = {
  id: "brutal-hunter",
  name: "Brutal Hunter",
  tags: ["Noxus"],
  text: "[Empower] [3] [Empowered][>] I have +2 [M] and [Ganking].",
  type: "unit",
  cost: cost(3, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [empower(cost(3)), whileEmpowered(2), keywordWhileEmpowered("ganking")],
};

export const dameTheDespoiler: CardInstance = {
  id: "dame-the-despoiler",
  name: "Dame the Despoiler",
  tags: ["Noxus"],
  text: "[Empower] [5][Body] [Empowered][>] When I attack or defend, choose a unit here. Increase my Might to its Might this turn, then give me +1 [M] this turn.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [
    empower(cost(5, "body", 1)),
    empowered({
      kind: "triggered",
      // R464.2.c — no designation named: "attack or defend".
      trigger: { on: "designated", subject: "self" },
      targeting: { filters: [{ type: "unit", atSource: true }] },
      effect: seq({ op: "raiseSourceMightTo", targetIndex: 0, duration: "thisTurn" }, onSource(modifyMight(1, "thisTurn"))),
    }),
  ],
};

export const legionMarauder: CardInstance = {
  id: "legion-marauder",
  name: "Legion Marauder",
  tags: ["Trifarian", "Noxus"],
  text: "[Empower] — [1] or [Body] [Empowered][>] I have +1 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["body"],
  keywords: [],
  // "Pay either cost": R827.3 — two [Empower] instances, each its own ability.
  abilities: [empower(cost(1)), empower(cost(0, "body", 1)), whileEmpowered(1)],
};

export const gangplankNaval = champion({
  id: "gangplank-naval",
  name: "Gangplank, Naval",
  tags: ["Gangplank", "Bilgewater"],
  text: "[Empower] [Body][Body] [Empowered][>] If a spell or ability that chooses me would stun me, give me -[M], or return me to hand, give me +3 [M] this turn instead.",
  cost: cost(6),
  might: 6,
  domains: ["body"],
  keywords: [],
  abilities: [
    empower(cost(0, "body", 2)),
    // R369 — read by `stun`, `modifyMight` and `returnToHand` as they resolve.
    empowered(passive({ target: "self" }, { layer: "ability", op: "harmBecomesPump", amount: 3 })),
  ],
});

export const renektonBrute = champion({
  id: "renekton-brute",
  name: "Renekton, Brute",
  tags: ["Renekton", "Shurima"],
  text: "[1]: Give me +1 [M] this turn. When my Might becomes 10 or more, empower me. [Empowered][>] I have [Ganking] and [Deflect].",
  cost: cost(5),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    activated([{ kind: "pay", cost: cost(1) }], onSource(modifyMight(1, "thisTurn"))),
    // Watched where Might is changed directly, as R709's Mighty is (mechanic-survey.md).
    { kind: "triggered", trigger: { on: "mightReached", subject: "self", atLeast: 10 }, effect: { op: "empowerSelf" } },
    keywordWhileEmpowered("ganking"),
    keywordWhileEmpowered("deflect"),
  ],
});

// ---------------------------------------------------------------------------
// Other units.
// ---------------------------------------------------------------------------

export const corruptedDragon: CardInstance = {
  id: "corrupted-dragon",
  name: "Corrupted Dragon",
  tags: ["Dragon", "Shadow Isles"],
  text: "If your score is not within 3 points of the Victory Score, I enter ready. When I attack, you may move any number of enemy units here each with 5 [M] or less to their base.",
  type: "unit",
  cost: cost(10, "body", 2),
  might: 10,
  domains: ["body"],
  keywords: [],
  abilities: [
    entersReady({ kind: "not", of: nearVictory("you", 3) }),
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      effect: { op: "moveUnitsHereHome", controller: "enemy", maxMight: 5 },
    },
  ],
};

export const fretfulFeline: CardInstance = {
  id: "fretful-feline",
  name: "Fretful Feline",
  tags: ["Cat", "Piltover"],
  text: "When I become ready, give me +2 [M] this turn.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "readied", subject: "self" }, effect: onSource(modifyMight(2, "thisTurn")) }],
};

export const khaZixEvolvingHunter = champion({
  id: "kha-zix-evolving-hunter",
  name: "Kha'Zix, Evolving Hunter",
  tags: ["Kha'Zix", "The Void"],
  text: "[Hunt] When I attack, you may spend 3 XP to deal damage equal to my Might to an enemy unit here.",
  cost: cost(5, "body", 1),
  might: 5,
  domains: ["body"],
  keywords: ["hunt"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      // R383.3.b — the cost after "you may" is the trigger's base cost.
      costs: [{ kind: "spendXP", amount: 3 }],
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: dealMightDamage("source"),
    },
  ],
});

export const noxianDemolitionist: CardInstance = {
  id: "noxian-demolitionist",
  name: "Noxian Demolitionist",
  tags: ["Noxus"],
  text: "When I conquer, you may kill a gear with Energy cost no more than my Might.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      targeting: { filters: [{ type: "gear", maxEnergySourceMight: true }] },
      effect: kill(0),
    },
  ],
};

export const profiteer: CardInstance = {
  id: "profiteer",
  name: "Profiteer",
  tags: ["Shurima"],
  text: "When you play me, you may disempower something you control to empower a legend, unit, or gear.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      targeting: {
        filters: [
          // R442.1.a — only something Empowered can be disempowered.
          { type: "unit", orType: "gear", orLegend: true, controller: "friendly", empowered: true },
          { type: "unit", orType: "gear", orLegend: true },
        ],
      },
      // "…to empower": the empower happens only if the disempower did.
      effect: ifThen({ kind: "targetEmpowered", targetIndex: 0 }, seq({ op: "disempower", targetIndex: 0 }, { op: "empower", targetIndex: 1 })),
    },
  ],
};

export const repairSpecialist: CardInstance = {
  id: "repair-specialist",
  name: "Repair Specialist",
  tags: ["Zaun"],
  text: "I have [Assault] equal to the number of gear you control.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: [],
  // R807.2 — Assault values sum, so one instance worth the count.
  abilities: [passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "assault", per: { controller: "friendly", cardType: "gear" } })],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const cataclysmicDuel: CardInstance = {
  id: "cataclysmic-duel",
  name: "Cataclysmic Duel",
  text: "Each player chooses a unit they control. Kill the rest.",
  type: "spell",
  cost: cost(8, "body", 3),
  domains: ["body"],
  keywords: [],
  abilities: [activated([], { op: "eachKeepsOneUnit" })],
};

export const decreeOfStrength: CardInstance = {
  id: "decree-of-strength",
  name: "Decree of Strength",
  text: "Choose an opponent. They reveal their hand and you choose a Mind card from it. They recycle that card.",
  type: "spell",
  cost: cost(1),
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      ...activated([], { op: "recycleFromOpponentHand", domain: "mind", playerIndex: 0 }),
      targeting: { filters: [{ type: "player", controller: "enemy" }] },
    },
  ],
};

export const gutturalRoar: CardInstance = {
  id: "guttural-roar",
  name: "Guttural Roar",
  text: "[Action] Give a unit +2 [M] this turn. If it's [Empowered], give it +4 [M] this turn instead.",
  type: "spell",
  cost: cost(2),
  domains: ["body"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], ifThen({ kind: "targetEmpowered", targetIndex: 0 }, modifyMight(4, "thisTurn"), modifyMight(2, "thisTurn")), "action"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const wildClaw: CardInstance = {
  id: "wild-claw",
  name: "Wild Claw",
  text: "Look at the top 5 cards of your Main Deck. You may banish a unit or gear from among them and play it, reducing its Energy cost by [5]. Recycle the rest. Then you may do this: Empower it.",
  type: "spell",
  cost: cost(7, "body", 1),
  domains: ["body"],
  keywords: [],
  // Played through a one-card permission with the next action, as Reinforce's
  // is; "you may … Empower it" is always taken (mechanic-survey.md).
  abilities: [activated([], { op: "revealBanishPlay", count: 5, onlyType: "unit", orType: "gear", reduceEnergy: 5, look: true, empower: true })],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const hextechDisc: CardInstance = {
  id: "hextech-disc",
  name: "Hextech Disc",
  text: "[Empower] — Exhaust. Disempower this, [1], Exhaust: Play a 3 [M] Mech unit token to your base.",
  type: "gear",
  cost: cost(4, "body", 1),
  domains: ["body"],
  keywords: [],
  abilities: [empower(exhaustSelf), activated([{ kind: "disempowerSelf" }, { kind: "pay", cost: cost(1) }, exhaustSelf], createToken("mech", 1, { to: "base" }))],
};

export const jaggedCutlass: CardInstance = {
  id: "jagged-cutlass",
  name: "Jagged Cutlass",
  tags: ["Equipment"],
  text: "[Equip] [Body] (+2 [M]) I can't be moved by enemy spells and abilities.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  attachment: {
    mightBonus: 2,
    abilities: [restrict({ what: "move", by: "enemy", source: "effect" })],
  },
  abilities: [equip(cost(0, "body", 1))],
};

export const platewyrmEgg: CardInstance = {
  id: "platewyrm-egg",
  name: "Platewyrm Egg",
  text: "This enters exhausted. [Empower] — [1], Exhaust. [Reaction][>] Exhaust: [Add] [1]. If this is [Empowered], [Add] [2] instead.",
  type: "gear",
  cost: cost(3),
  domains: ["body"],
  keywords: [],
  abilities: [
    { kind: "entryReplacement", exhausted: true },
    empower(cost(1), exhaustSelf),
    // Two abilities rather than one conditional, so each is still a plain
    // [Add] that can be used while paying (R444.2.c), as Honeyfruit's are.
    { ...activated([exhaustSelf], { op: "addEnergy", amount: 1 }, "reaction"), when: { kind: "notEmpowered" } },
    { ...activated([exhaustSelf], { op: "addEnergy", amount: 2 }, "reaction"), when: { kind: "empowered" } },
  ],
};

export const toolsOfEmpire: CardInstance = {
  id: "tools-of-empire",
  name: "Tools of Empire",
  text: "[Empower] [2] Exhaust: Give a unit +2 [M] this turn. If this is [Empowered], give that unit +4 [M] this turn instead.",
  type: "gear",
  cost: cost(4),
  domains: ["body"],
  keywords: [],
  abilities: [
    empower(cost(2)),
    {
      ...activated([exhaustSelf], ifThen({ kind: "empowered" }, modifyMight(4, "thisTurn"), modifyMight(2, "thisTurn"))),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};
