/**
 * Collection cards: fury-ven. Fury cards from Vendetta (VEN) that no built-in
 * deck list uses. See runs/card-todo/fury-ven.json for the card list and
 * runs/card-todo/BRIEF.md for how this file is built; `tests/fury-ven.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/fury-ven.ts`).
 */
import {
  activated,
  additionalCost,
  attachSelf,
  burn,
  dealDamage,
  discardCost,
  draw,
  empower,
  entersReady,
  grantKeywordFor,
  ifThen,
  modifyMight,
  onSource,
  paidAdditionalCost,
  passive,
  ready,
  seq,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [{ kind: "pay", cost: price }],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

/** "[Empowered][>] I have +N [M]." */
const whileEmpowered = (amount: number): Ability =>
  passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount }, { when: "empowered" });

/** "[Empowered][>] I have [Keyword]." */
const keywordWhileEmpowered = (keyword: "deflect" | "assault", value?: number): Ability =>
  passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword, ...(value !== undefined ? { value } : {}) }, { when: "empowered" });

/**
 * "If you control fewer runes than an opponent at the start of your Beginning
 * Phase, give me …". R383.2.a.1 — the "if" is part of the trigger condition,
 * so it is asked as the phase begins.
 */
const behindOnRunes = (effect: Effect): Ability => ({
  kind: "triggered",
  trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
  requires: { kind: "fewerRunesThanOpponent" },
  effect: onSource(effect),
});

const whenIAttack = { on: "designated", subject: "self", designation: "attacker" } as const;

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const baccaiReaper: CardInstance = {
  id: "baccai-reaper",
  name: "Baccai Reaper",
  tags: ["Shurima"],
  text: "When I attack, you may pay [Fury] to give me [Assault 2] this turn. (+2 [M] while I'm an attacker.)",
  type: "unit",
  cost: cost(3, "fury", 1),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R383.3.b — the pay after "you may" is the trigger's base cost.
      kind: "triggered",
      trigger: whenIAttack,
      optional: true,
      costs: [{ kind: "pay", cost: cost(0, "fury", 1) }],
      effect: onSource(grantKeywordFor("assault", "thisTurn", 2)),
    },
  ],
};

export const baccaiSandspinner: CardInstance = {
  id: "baccai-sandspinner",
  name: "Baccai Sandspinner",
  tags: ["Shurima"],
  text: "[Empower] [5]. This ability costs [3] less if you control 4 or fewer runes. [Empowered][>] I have [Deflect] and [Assault 2].",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["fury"],
  keywords: [],
  abilities: [
    empower({ kind: "pay", cost: cost(5), lessIf: { when: { kind: "runesAtMost", count: 4 }, energy: 3 } }),
    keywordWhileEmpowered("deflect"),
    keywordWhileEmpowered("assault", 2),
  ],
};

export const bladeTwirler: CardInstance = {
  id: "blade-twirler",
  name: "Blade Twirler",
  tags: ["Yordle", "Ionia"],
  text: "The first time I move each turn, choose a player. They [Burn 1].",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // Moves are counted as they happen (tasks.ts), so the first is the one
      // that leaves the count at exactly 1 (Yasuo, Windrider's reading).
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      requires: { kind: "sourceMovesThisTurn", count: 1 },
      targeting: { filters: [{ type: "player" }] },
      effect: burn(1, 0),
    },
  ],
};

export const dravenShowboat: CardInstance = {
  id: "draven-showboat",
  name: "Draven, Showboat",
  supertypes: ["champion"],
  tags: ["Draven", "Noxus"],
  text: "My Might is increased by your points.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMightPer", amount: 1, count: { points: true } })],
};

export const duneSurfer: CardInstance = {
  id: "dune-surfer",
  name: "Dune Surfer",
  tags: ["Shurima"],
  text: "You ignore [Tank] while assigning combat damage here.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  // Read by combat damage assignment (`ignoresTankAt`), R465.2.c.6.
  abilities: [passive({ target: "self" }, { layer: "ability", op: "ignoreTankHere" })],
};

export const eclipseDragon: CardInstance = {
  id: "eclipse-dragon",
  name: "Eclipse Dragon",
  tags: ["Dragon", "Mount Targon"],
  text: "[Accelerate] When I move, if you control 4 or fewer runes, draw 1.",
  type: "unit",
  cost: cost(8),
  might: 8,
  domains: ["fury"],
  keywords: ["accelerate"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, requires: { kind: "runesAtMost", count: 4 }, effect: draw(1) },
  ],
};

export const forsakenBaccai: CardInstance = {
  id: "forsaken-baccai",
  name: "Forsaken Baccai",
  tags: ["Shurima"],
  text: "If you control fewer runes than an opponent at the start of your Beginning Phase, give me +1 [M] this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  abilities: [behindOnRunes(modifyMight(1, "thisTurn"))],
};

export const morganaVindictive: CardInstance = {
  id: "morgana-vindictive",
  name: "Morgana, Vindictive",
  supertypes: ["champion"],
  tags: ["Demacia", "Morgana"],
  text: "[Ambush] When you play me, deal damage to a unit equal to the damage marked on it.",
  type: "unit",
  cost: cost(5, "fury", 1),
  might: 5,
  domains: ["fury"],
  keywords: ["ambush"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit" }] },
      effect: { op: "dealDamage", amount: 0, targetIndex: 0, damageOf: { targetIndex: 0 } },
    },
  ],
};

export const oasisRaider: CardInstance = {
  id: "oasis-raider",
  name: "Oasis Raider",
  tags: ["Shurima"],
  text: "If you control fewer runes than an opponent at the start of your Beginning Phase, give me +2 [M] and [Ganking] this turn.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [behindOnRunes(seq(modifyMight(2, "thisTurn"), grantKeywordFor("ganking", "thisTurn")))],
};

export const punchingPoro: CardInstance = {
  id: "punching-poro",
  name: "Punching Poro",
  tags: ["Poro", "Ionia"],
  text: "[Empower] — Discard 1 [Empowered][>] I have +1 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  abilities: [empower(discardCost(1)), whileEmpowered(1)],
};

export const shadowAssassin: CardInstance = {
  id: "shadow-assassin",
  name: "Shadow Assassin",
  tags: ["Ionia"],
  text: "I enter ready if you have a card with my name in your trash.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [entersReady({ kind: "ownNameInTrash" })],
};

export const shadowFiend: CardInstance = {
  id: "shadow-fiend",
  name: "Shadow Fiend",
  tags: ["Ionia"],
  text: "[Empower] [2][Fury] [Empowered][>] I have [Assault 3].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  abilities: [empower(cost(2, "fury", 1)), keywordWhileEmpowered("assault", 3)],
};

export const twilightReveler: CardInstance = {
  id: "twilight-reveler",
  name: "Twilight Reveler",
  tags: ["Ionia"],
  text: "When I attack, ready another friendly unit.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: whenIAttack,
      targeting: { filters: [{ type: "unit", controller: "friendly", excludeSource: true }] },
      effect: ready(0),
    },
  ],
};

export const viDestructive: CardInstance = {
  id: "vi-destructive",
  name: "Vi, Destructive",
  supertypes: ["champion"],
  tags: ["Vi", "Piltover"],
  text: "[Ganking] Recycle 1 from your trash: Give me +1 [M] this turn.",
  type: "unit",
  cost: cost(2, "fury", 1),
  might: 3,
  domains: ["fury"],
  keywords: ["ganking"],
  abilities: [
    // R416.1 — the recycled card goes from the trash to the bottom of the Main Deck.
    activated([{ kind: "chosen", does: "recycle", fromTrash: true, count: 1 }], onSource(modifyMight(1, "thisTurn"))),
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const consumingCurse: CardInstance = {
  id: "consuming-curse",
  name: "Consuming Curse",
  text: "[Action] Deal 2 to a unit at a battlefield. This deals 1 Bonus Damage for each card with this name in your trash.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      ...activated([], { op: "dealDamage", amount: 2, targetIndex: 0, bonusPerNameInTrash: 1 }, "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

export const decreeOfRage: CardInstance = {
  id: "decree-of-rage",
  name: "Decree of Rage",
  text: "[Action] This can't be countered. Deal 4 to an enemy Calm ([Calm]) unit.",
  type: "spell",
  cost: cost(1, "fury", 1),
  domains: ["fury"],
  // "This can't be countered" is the [Uncounterable] keyword (restrictions.ts).
  keywords: ["action", "uncounterable"],
  abilities: [
    {
      ...activated([], dealDamage(4, 0), "action"),
      targeting: { filters: [{ type: "unit", controller: "enemy", domain: "calm" }] },
    },
  ],
};

export const ruthlessStrike: CardInstance = {
  id: "ruthless-strike",
  name: "Ruthless Strike",
  text: "[Action] As an additional cost to play this, you may discard 1. Deal 3 to a unit at a battlefield. If you paid the additional cost, deal 5 to it instead.",
  type: "spell",
  cost: cost(3),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    additionalCost(discardCost(1)),
    {
      ...activated([], ifThen(paidAdditionalCost, dealDamage(5, 0), dealDamage(3, 0)), "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const endlessRiches: CardInstance = {
  id: "endless-riches",
  name: "Endless Riches",
  text: "When you play this, banish your hand and trash, then [Burn 7]. Skip your Draw Phase. You may play cards from your trash. If a card would go to your trash from anywhere other than your Main Deck, banish it instead.",
  type: "gear",
  cost: cost(5, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    // Burned cards come from the Main Deck, so they stay in the trash.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect: seq({ op: "banishZones", zones: ["hand", "trash"] }, burn(7)) },
    // R443 — read by the turn structure.
    passive({ target: "self" }, { layer: "ability", op: "skipDrawPhase" }),
    // Read by `playZonesFor` (zones.ts); costs are paid as normal.
    passive({ target: "self" }, { layer: "ability", op: "playFromTrash" }),
    // A replacement on the move into the trash, read by `intoTrash` (trash.ts).
    passive({ target: "self" }, { layer: "ability", op: "trashToBanishment" }),
  ],
};

export const pendulumBlade: CardInstance = {
  id: "pendulum-blade",
  name: "Pendulum Blade",
  tags: ["Equipment"],
  text: "[Equip] [Fury] (+1 [M]) When I move to a battlefield, give me +2 [M] this turn.",
  type: "gear",
  cost: cost(3),
  domains: ["fury"],
  keywords: [],
  attachment: {
    mightBonus: 1,
    // R718.3 — appended to the unit's text, so "I" is the unit it is attached to.
    abilities: [
      { kind: "triggered", trigger: { on: "unitMoved", subject: "self", to: "battlefield" }, effect: onSource(modifyMight(2, "thisTurn")) },
    ],
  },
  abilities: [equip(cost(0, "fury", 1))],
};

export const rageAmplifier: CardInstance = {
  id: "rage-amplifier",
  name: "Rage Amplifier",
  text: "[Empower] [6][Fury] Your units have +1 [M]. If I'm [Empowered], they have +2 [M] instead.",
  type: "gear",
  cost: cost(4, "fury", 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    empower(cost(6, "fury", 1)),
    passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 }),
    // "+2 instead" is the +1 above and one more while I'm Empowered.
    { ...passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 1 }), sourceEmpowered: true },
  ],
};
