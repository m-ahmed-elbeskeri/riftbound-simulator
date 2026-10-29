/**
 * One Champion unit for each Legend whose champions no other file provides,
 * so every Legend can head a legal deck (R103.2.a.2). Like the rest of the
 * collection they live in `collection.ts`; `tests/champions.test.ts` fires
 * every ability here and records it in the ledger
 * (`tests/collection-abilities.ts`).
 */
import {
  activated,
  additionalCost,
  anthemMight,
  buff,
  createToken,
  discard,
  discardCost,
  draw,
  empower,
  gainXP,
  grantKeywordFor,
  modifyMight,
  onSource,
  passive,
  ready,
  restrict,
  scorePoint,
  seq,
  stun,
} from "../builders.js";
import type { Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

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

const self = (effect: Effect): Effect => onSource(effect);

// ---------------------------------------------------------------------------
// Fury.
// ---------------------------------------------------------------------------

export const renektonRageFueled = champion({
  id: "renekton-rage-fueled",
  name: "Renekton, Rage Fueled",
  tags: ["Renekton", "Shurima"],
  text: "[Accelerate] When I attack, if you control 4 or fewer runes, deal 2 to all enemy units here.",
  cost: cost(6),
  might: 6,
  domains: ["fury"],
  keywords: ["accelerate"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      requires: { kind: "runesAtMost", count: 4 },
      effect: { op: "eachUnitHere", controller: "enemy", effect: { op: "dealDamage", amount: 2, targetIndex: 0 } },
    },
  ],
});

export const annieFiery = champion({
  id: "annie-fiery",
  name: "Annie, Fiery",
  tags: ["Annie", "Noxus"],
  text: "Your spells and abilities deal 1 Bonus Damage.",
  cost: cost(5, "fury", 1),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "ability", op: "bonusDamage", amount: 1 })],
});

export const dravenVanquisher = champion({
  id: "draven-vanquisher",
  name: "Draven, Vanquisher",
  tags: ["Draven", "Noxus"],
  // Vendetta errata (2026-07-23): "pay [Fury] to give me", a cost (R383.3.b),
  // which is how `costs` already had it.
  text: "When I win a combat, play a Gold gear token exhausted. When I attack or defend, you may pay [Fury] to give me +2 [M] this turn.",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "combatWon", subject: "self" }, effect: createToken("gold") },
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self" },
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "fury", 1) }],
      effect: self(modifyMight(2, "thisTurn")),
    },
  ],
});

export const jinxDemolitionist = champion({
  id: "jinx-demolitionist",
  name: "Jinx, Demolitionist",
  tags: ["Jinx", "Zaun"],
  text: "[Accelerate] [Assault 2] When you play me, discard 2.",
  cost: cost(3, "fury", 1),
  might: 4,
  assault: 2,
  domains: ["fury"],
  keywords: ["accelerate", "assault"],
  abilities: [{ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: discard(2) }],
});

export const zedFromTheShadows = champion({
  id: "zed-from-the-shadows",
  name: "Zed, From the Shadows",
  tags: ["Zed", "Ionia"],
  text: "You may discard 1 as an additional cost to play me. When you play me, if you paid the additional cost, play a 0 [M] Shadow Clone unit token.",
  cost: cost(4, "fury", 1),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    additionalCost(discardCost(1)),
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "paidAdditionalCost" },
      effect: createToken("shadowClone"),
    },
  ],
});

// ---------------------------------------------------------------------------
// Body.
// ---------------------------------------------------------------------------

export const sivirAmbitious = champion({
  id: "sivir-ambitious",
  name: "Sivir, Ambitious",
  tags: ["Sivir", "Shurima"],
  text: "[Deflect 2] When I conquer after an attack, if you assigned 5 or more excess damage to enemy units, you may deal that much to an enemy unit.",
  cost: cost(6, "body", 3),
  might: 7,
  deflect: 2,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      requires: { kind: "excessDamageAtEvent", atLeast: 5 },
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
      effect: { op: "dealExcess", targetIndex: 0 },
    },
  ],
});

export const missFortuneCaptain = champion({
  id: "miss-fortune-captain",
  name: "Miss Fortune, Captain",
  tags: ["Miss Fortune", "Pirate", "Bilgewater"],
  text: "[Accelerate] [Ganking] The first time I move each turn, you may ready something else that's exhausted.",
  cost: cost(5, "body", 1),
  might: 5,
  domains: ["body"],
  keywords: ["accelerate", "ganking"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      oncePerTurn: true,
      optional: true,
      targeting: { filters: [{ type: "unit", orType: "gear", orLegend: true, orRune: true, exhausted: true, excludeSource: true }] },
      effect: ready(0),
    },
  ],
});

export const jayceHammerInHand = champion({
  id: "jayce-hammer-in-hand",
  name: "Jayce, Hammer in Hand",
  tags: ["Jayce", "Piltover"],
  text: "When I become ready, choose one to give me this turn — [Assault 2] / [Deflect 2] / [Ganking]",
  cost: cost(4, "body", 1),
  might: 5,
  domains: ["body"],
  keywords: [],
  abilities: [
    {
      // Awaken readying him counts (R315.1 — his controller readies him).
      kind: "triggered",
      trigger: { on: "readied", subject: "self" },
      effect: self(grantKeywordFor("assault", "thisTurn", 2)),
      modes: [
        { effect: self(grantKeywordFor("assault", "thisTurn", 2)) },
        { effect: self(grantKeywordFor("deflect", "thisTurn", 2)) },
        { effect: self(grantKeywordFor("ganking", "thisTurn")) },
      ],
    },
  ],
});

export const ambessaTheWolf = champion({
  id: "ambessa-the-wolf",
  name: "Ambessa, The Wolf",
  tags: ["Ambessa", "Noxus"],
  text: "[Empower] [3][Body] [Empowered][>] I have +3 [M] and can't be dealt damage unless I'm in combat.",
  cost: cost(4),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    empower(cost(3, "body", 1)),
    passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 3 }, { when: "empowered" }),
    { ...restrict({ what: "beDealtDamage" }, { target: "self" }, { when: "empowered" }), unless: { when: "inCombat" } },
  ],
});

export const garenRugged = champion({
  id: "garen-rugged",
  name: "Garen, Rugged",
  tags: ["Garen", "Elite", "Demacia"],
  text: "[Assault 2], [Shield 2]",
  cost: cost(6, "body", 1),
  might: 5,
  assault: 2,
  shield: 2,
  domains: ["body"],
  keywords: ["assault", "shield"],
  abilities: [],
});

export const lucianMerciless = champion({
  id: "lucian-merciless",
  name: "Lucian, Merciless",
  tags: ["Lucian", "Demacia", "Sentinel"],
  text: "[Weaponmaster] The first time I conquer each turn, ready me.",
  cost: cost(3),
  might: 3,
  domains: ["body"],
  keywords: ["weaponmaster"],
  abilities: [
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, oncePerTurn: true, effect: { op: "readySelf" } },
  ],
});

export const volibearImposing = champion({
  id: "volibear-imposing",
  name: "Volibear, Imposing",
  tags: ["Volibear", "Freljord"],
  text: "[Shield 3] [Tank] When an opponent moves to a battlefield other than mine, draw 1.",
  cost: cost(12, "body", 2),
  might: 10,
  shield: 3,
  domains: ["body"],
  keywords: ["shield", "tank"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitMoved", subject: "enemy", to: "battlefield", notToSource: true }, effect: draw(1) },
  ],
});

export const settBrawler = champion({
  id: "sett-brawler",
  name: "Sett, Brawler",
  tags: ["Sett", "Ionia"],
  text: "When I'm played and when I conquer, buff me. Spend my buff: Give me +4 [M] this turn.",
  cost: cost(5, "body", 1),
  might: 4,
  domains: ["body"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: self(buff(0)) },
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "conquer" }, effect: self(buff(0)) },
    activated([{ kind: "spendBuff" }], self(modifyMight(4, "thisTurn"))),
  ],
});

export const poppyParagon = champion({
  id: "poppy-paragon",
  name: "Poppy, Paragon",
  tags: ["Poppy", "Yordle", "Demacia"],
  text: "[Deflect] When you play me, if an opponent's score is within 3 points of the Victory Score, ready me and gain 3 XP.",
  cost: cost(5),
  might: 5,
  domains: ["body"],
  keywords: ["deflect"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "nearVictory", who: "anyOpponent", within: 3 },
      effect: seq({ op: "readySelf" }, gainXP(3)),
    },
  ],
});

// ---------------------------------------------------------------------------
// Mind.
// ---------------------------------------------------------------------------

export const renataGlascMastermind = champion({
  id: "renata-glasc-mastermind",
  name: "Renata Glasc, Mastermind",
  tags: ["Renata Glasc", "Zaun"],
  text: "[1][Mind]: Draw 1. [4][Mind][Mind][Mind][Mind], Exhaust: Score 1 point. Use my abilities only while I'm at a battlefield.",
  cost: cost(5),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    { ...activated([{ kind: "pay", cost: cost(1, "mind", 1) }], draw(1)), when: { kind: "sourceAtBattlefield" } },
    {
      ...activated([{ kind: "pay", cost: cost(4, "mind", 4) }, { kind: "exhaustSelf" }], scorePoint(1)),
      when: { kind: "sourceAtBattlefield" },
    },
  ],
});

export const luxIlluminated = champion({
  id: "lux-illuminated",
  name: "Lux, Illuminated",
  tags: ["Lux", "Demacia"],
  text: "When you play a spell that costs [5] or more, give me +3 [M] this turn.",
  cost: cost(6, "mind", 1),
  might: 5,
  domains: ["mind"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly", minEnergy: 5 }, effect: self(modifyMight(3, "thisTurn")) }],
});

export const viktorInnovator = champion({
  id: "viktor-innovator",
  name: "Viktor, Innovator",
  tags: ["Viktor", "Zaun"],
  text: "When you play a card on an opponent's turn, play a 1 [M] Recruit unit token in your base.",
  cost: cost(4, "mind", 1),
  might: 3,
  domains: ["mind"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly" }, requires: { kind: "opponentsTurn" }, effect: createToken("recruit", 1, { to: "base" }) },
  ],
});

export const melNewlyAwakened = champion({
  id: "mel-newly-awakened",
  name: "Mel, Newly Awakened",
  tags: ["Mel", "Noxus"],
  text: "When you play me, draw 1. [Empower] [3] [Empowered][>] Your spells and abilities can't be countered. If a spell or ability you control would give -[M] to a unit it chooses, it gives an additional -1 [M].",
  cost: cost(4, "mind", 1),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: draw(1) },
    empower(cost(3)),
    { kind: "restrictionAura", what: "beCountered", affects: "friendly", when: { kind: "empowered" } },
    passive({ target: "self" }, { layer: "ability", op: "extraMinusMight", amount: 1 }, { when: "empowered" }),
  ],
});

export const rumbleScrapper = champion({
  id: "rumble-scrapper",
  name: "Rumble, Scrapper",
  tags: ["Rumble", "Mech", "Yordle", "Bandle City"],
  text: "Your Mechs have +1 [M]. When I hold, play a 3 [M] Mech unit token to your base.",
  cost: cost(5, "mind", 1),
  might: 4,
  domains: ["mind"],
  keywords: [],
  abilities: [
    passive({ target: "friendlyUnits", tag: "Mech" }, { layer: "arithmetic", op: "addMight", amount: 1 }),
    { kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: createToken("mech", 1, { to: "base" }) },
  ],
});

// ---------------------------------------------------------------------------
// Order.
// ---------------------------------------------------------------------------

export const dariusExecutioner = champion({
  id: "darius-executioner",
  name: "Darius, Executioner",
  tags: ["Darius", "Trifarian", "Noxus"],
  text: "[Legion] — When you play me, ready me. Other friendly units have +1 [M] here.",
  cost: cost(6, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [
    // R812.2 — [Legion] gates the play effect on another card played this turn.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, requires: { kind: "legion" }, effect: { op: "readySelf" } },
    anthemMight(1),
  ],
});

export const viPeacekeeper = champion({
  id: "vi-peacekeeper",
  name: "Vi, Peacekeeper",
  tags: ["Vi", "Piltover"],
  text: "[Ambush] When I attack, [Stun] an enemy unit here.",
  cost: cost(5, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: ["ambush"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: stun(0),
    },
  ],
});

export const rekSaiSwarmQueen = champion({
  id: "rek-sai-swarm-queen",
  name: "Rek'Sai, Swarm Queen",
  tags: ["Rek'Sai", "The Void"],
  text: "When I attack, you may reveal the top 2 cards of your Main Deck. You may banish one, then play it. If it is a unit, you may play it here. Recycle the rest.",
  cost: cost(5, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // Erratad text. A unit is banished and played as this resolves, here
      // or wherever a unit may go; anything else is banished and played
      // through a permission (mechanic-survey.md). Unplayed, it stays banished.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      effect: { op: "revealPlayUnitHere", count: 2 },
    },
  ],
});
