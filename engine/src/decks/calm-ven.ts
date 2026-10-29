/**
 * Calm cards from Vengeance (VEN) that no built-in deck list uses. Like the
 * other Calm sets they live in the collection (`collection.ts`);
 * `tests/calm-ven.test.ts` fires every ability here and records it in the
 * ledger (`tests/collection-abilities.ts`).
 */
import {
  activated,
  attachSelf,
  costAura,
  counterSpell,
  dealDamage,
  delay,
  draw,
  empower,
  flow,
  ifThen,
  kill,
  modifyMight,
  onSource,
  passive,
  readyRunes,
  restrict,
  seq,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import type { CardInstance, Cost, Domain } from "../state.js";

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

// ---------------------------------------------------------------------------
// Empower.
// ---------------------------------------------------------------------------

export const frostcoatMother: CardInstance = {
  id: "frostcoat-mother",
  name: "Frostcoat Mother",
  tags: ["Dog", "Freljord"],
  text: "[Empower] [12]. This ability costs [1] less for each rune you control. [Empowered][>] I have +3 [M].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [empower({ kind: "pay", cost: cost(12), lessPerRune: true }), whileEmpowered(3)],
};

export const steelPaws: CardInstance = {
  id: "steel-paws",
  name: "Steel Paws",
  tags: ["Cat", "Piltover"],
  text: "[Deflect] [Empower] [7] [Empowered][>] I have +7 [M].",
  type: "unit",
  cost: cost(1),
  might: 0,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [empower(cost(7)), whileEmpowered(7)],
};

export const sereneAscetic: CardInstance = {
  id: "serene-ascetic",
  name: "Serene Ascetic",
  tags: ["Ionia"],
  text: "[Empower] [3] [Empowered][>] I have [Deflect] and [Shield 3].",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    empower(cost(3)),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" }, { when: "empowered" }),
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword: "shield", value: 3 }, { when: "empowered" }),
  ],
};

export const mournfulWitness: CardInstance = {
  id: "mournful-witness",
  name: "Mournful Witness",
  tags: ["Fae", "Ionia"],
  text: "When a combat that I was in ends, empower me. [Empowered][>] I have +2 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "combatEnded", subject: "self" }, effect: { op: "empowerSelf" } }, whileEmpowered(2)],
};

export const helmOfSuppression: CardInstance = {
  id: "helm-of-suppression",
  name: "Helm of Suppression",
  text: "[Empower] [4][Calm] Opponents' spells cost [1] more. If this is [Empowered], they cost [1][A] more instead.",
  type: "gear",
  cost: cost(4, "calm", 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    empower(cost(4, "calm", 1)),
    costAura({ affects: "enemy", match: { type: "spell" }, increase: { energy: 1 }, when: { kind: "notEmpowered" } }),
    costAura({ affects: "enemy", match: { type: "spell" }, increase: { energy: 1, anyPower: 1 }, when: { kind: "empowered" } }),
  ],
};

export const sanction: CardInstance = {
  id: "sanction",
  name: "Sanction",
  text: "[Reaction] Choose one — Empower a unit. Disempower it at end of turn. / Disempower a unit that's [Empowered]. Empower it at end of turn.",
  type: "spell",
  cost: cost(3, "calm", 1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      effect: { op: "empower", targetIndex: 0 },
      modes: [
        {
          effect: seq({ op: "empower", targetIndex: 0 }, delay("endOfTurn", { op: "disempower", targetIndex: 0 })),
          targeting: { filters: [{ type: "unit" }] },
        },
        {
          // "a unit that's [Empowered]" — checked as it resolves.
          effect: ifThen(
            { kind: "targetEmpowered", targetIndex: 0 },
            seq({ op: "disempower", targetIndex: 0 }, delay("endOfTurn", { op: "empower", targetIndex: 0 })),
          ),
          targeting: { filters: [{ type: "unit" }] },
        },
      ],
    },
  ],
};

export const tombRaiderBarbara: CardInstance = {
  id: "tomb-raider-barbara",
  name: "Tomb-Raider Barbara",
  tags: ["Shurima"],
  text: "When you play me, if you control 7 or more runes, choose an enemy gear. If it's [Empowered], disempower it. Otherwise, kill it.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      requires: { kind: "runesAtLeast", count: 7 },
      targeting: { filters: [{ type: "gear", controller: "enemy" }] },
      effect: ifThen({ kind: "targetEmpowered", targetIndex: 0 }, { op: "disempower", targetIndex: 0 }, kill(0)),
    },
  ],
};

// ---------------------------------------------------------------------------
// Combat and moving.
// ---------------------------------------------------------------------------

export const affectionatePoro: CardInstance = {
  id: "affectionate-poro",
  name: "Affectionate Poro",
  tags: ["Poro", "Noxus"],
  text: "When a combat that I was in ends, if I haven't been dealt damage this turn, draw 1.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "combatEnded", subject: "self" },
      requires: { kind: "sourceUndamaged" },
      effect: draw(1),
    },
  ],
};

export const rivenShattered: CardInstance = {
  id: "riven-shattered",
  name: "Riven, Shattered",
  supertypes: ["champion"],
  tags: ["Noxus", "Riven"],
  text: "[Weaponmaster] When I attack, choose an enemy unit here. Deal 2 to it for each Equipment attached to me.",
  type: "unit",
  cost: cost(3, "calm", 1),
  might: 3,
  domains: ["calm"],
  keywords: ["weaponmaster"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      targeting: { filters: [{ type: "unit", controller: "enemy", atSource: true }] },
      effect: { op: "dealPerEquipment", amount: 2, targetIndex: 0 },
    },
  ],
};

export const pakaaProtector: CardInstance = {
  id: "pakaa-protector",
  name: "Pakaa Protector",
  tags: ["Cat", "Shurima"],
  text: "When I move, reveal the top card of your Main Deck. If it's a unit, draw it. Otherwise, put it in your trash and give me +2 [M] this turn.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      effect: { op: "revealTopDrawIf", cardType: "unit", otherwise: { trash: true, then: onSource(modifyMight(2, "thisTurn")) } },
    },
  ],
};

export const resonatingStrike: CardInstance = {
  id: "resonating-strike",
  name: "Resonating Strike",
  text: "[Hidden] [Reaction] Choose a battlefield you control and a unit you control at a different location. Move that unit to that battlefield and give it +2 [M] this turn.",
  type: "spell",
  cost: cost(2, "calm", 1),
  domains: ["calm"],
  keywords: ["hidden", "reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: {
        filters: [
          { type: "battlefield", controller: "friendly" },
          { type: "unit", controller: "friendly", notAt: 0 },
        ],
      },
      effect: seq({ op: "moveUnit", targetIndex: 1, to: "chosenBattlefield", atTargetIndex: 0 }, modifyMight(2, "thisTurn", {}, 1)),
    },
  ],
};

export const shadowDash: CardInstance = {
  id: "shadow-dash",
  name: "Shadow Dash",
  supertypes: ["signature"],
  tags: ["Shen"],
  text: "Move an enemy unit to a battlefield where you have units. If you have exactly two units there, they each get +1 [M] this turn. [Flow] [5][A][A]",
  type: "spell",
  // One Power pip on a two-domain card is [A] (mechanic-survey.md).
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["calm", "order"],
  keywords: [],
  abilities: [
    flow({ energy: 5, anyPower: 2 }),
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "enemy" }, { type: "battlefield", withYourUnits: true }] },
      effect: seq(
        { op: "moveUnit", targetIndex: 0, to: "chosenBattlefield", atTargetIndex: 1 },
        { op: "pairBonus", battlefieldIndex: 1, amount: 1 },
      ),
    },
  ],
};

// ---------------------------------------------------------------------------
// Runes, holding, and the rest.
// ---------------------------------------------------------------------------

export const esteemedHierophant: CardInstance = {
  id: "esteemed-hierophant",
  name: "Esteemed Hierophant",
  tags: ["Shurima"],
  text: "While you control 7 or more runes, prevent all damage that enemy spells and abilities would deal to me.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["calm"],
  keywords: [],
  // Written as Ambessa's restriction: damage that cannot be dealt and damage
  // that is all prevented come to the same thing (R437.2.a).
  abilities: [restrict({ what: "beDealtDamage", by: "enemy", source: "effect" }, { target: "self" }, { when: "runesAtLeast", amount: 7 })],
};

export const siphoningStrike: CardInstance = {
  id: "siphoning-strike",
  name: "Siphoning Strike",
  supertypes: ["signature"],
  tags: ["Nasus"],
  text: "Deal 4 to a unit at a battlefield. If you control 7 or more runes, deal 7 to it instead. When it dies this turn, channel 1 rune exhausted.",
  type: "spell",
  cost: cost(4),
  domains: ["calm", "mind"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: seq(
        { op: "grantDeathChannel", targetIndex: 0 },
        ifThen({ kind: "runesAtLeast", count: 7 }, dealDamage(7, 0), dealDamage(4, 0)),
      ),
    },
  ],
};

export const sandstoneChimera: CardInstance = {
  id: "sandstone-chimera",
  name: "Sandstone Chimera",
  tags: ["Shurima"],
  text: "While I'm at a battlefield, players only channel 1 rune at the start of their Channel Phase.",
  type: "unit",
  cost: cost(7, "calm", 2),
  might: 8,
  domains: ["calm"],
  keywords: [],
  // Read by the Channel Phase itself (turn.ts), which checks where I stand.
  abilities: [passive({ target: "self" }, { layer: "ability", op: "channelOnlyOne" })],
};

export const sonaHarmonious: CardInstance = {
  id: "sona-harmonious",
  name: "Sona, Harmonious",
  supertypes: ["champion"],
  tags: ["Sona", "Demacia"],
  text: "At the end of your turn, if I'm at a battlefield, ready up to 4 friendly runes.",
  type: "unit",
  cost: cost(4, "calm", 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
      requires: { kind: "sourceAtBattlefield" },
      effect: readyRunes(4),
    },
  ],
};

export const shenScourgeOfShadows: CardInstance = {
  id: "shen-scourge-of-shadows",
  name: "Shen, Scourge of Shadows",
  supertypes: ["champion"],
  tags: ["Shen", "Ionia"],
  text: "When I hold, if there is exactly one other unit you control here, draw 1.",
  type: "unit",
  cost: cost(5, "calm", 1),
  might: 6,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      requires: { kind: "friendlyOthersHere", count: 1 },
      effect: draw(1),
    },
  ],
};

export const ireliaFervent: CardInstance = {
  id: "irelia-fervent",
  name: "Irelia, Fervent",
  supertypes: ["champion"],
  tags: ["Irelia", "Ionia"],
  text: "[Deflect] When you choose or ready me, give me +1 [M] this turn.",
  type: "unit",
  cost: cost(5),
  might: 4,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitChosen", subject: "self" }, effect: onSource(modifyMight(1, "thisTurn")) },
    { kind: "triggered", trigger: { on: "readied", subject: "self" }, effect: onSource(modifyMight(1, "thisTurn")) },
  ],
};

export const olPoro: CardInstance = {
  id: "ol-poro",
  name: "Ol' Poro",
  tags: ["Poro", "Bandle City"],
  text: "I can't be played on your first, second, or third turns.",
  type: "unit",
  cost: cost(2),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [{ kind: "playRestriction", when: { kind: "ownTurnAtMost", count: 3 } }],
};

export const fieldMusicians: CardInstance = {
  id: "field-musicians",
  name: "Field Musicians",
  tags: ["Ionia"],
  text: "When you play me, give a unit +3 [M] this turn.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, targeting: { filters: [{ type: "unit" }] }, effect: modifyMight(3, "thisTurn") },
  ],
};

export const crumblingSands: CardInstance = {
  id: "crumbling-sands",
  name: "Crumbling Sands",
  text: "[Reaction] Counter a spell if an opponent has played another spell this turn.",
  type: "spell",
  cost: cost(1, "calm", 1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      kind: "activated",
      timing: "reaction",
      costs: [],
      targeting: { filters: [{ type: "spellOnChain" }] },
      effect: ifThen({ kind: "opponentPlayedOtherSpell", targetIndex: 0 }, counterSpell(0)),
    },
  ],
};

export const twilightShroud: CardInstance = {
  id: "twilight-shroud",
  name: "Twilight Shroud",
  text: "Give a friendly unit +1 [M] this turn. It can't be chosen by enemy spells and abilities this turn. [Flow] [2]",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    flow({ energy: 2 }),
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: seq(modifyMight(1, "thisTurn"), {
        op: "addModifier",
        targetIndex: 0,
        modification: { layer: "ability", op: "restrict", restriction: { what: "beChosen", by: "enemy" } },
        duration: "thisTurn",
      }),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const handHammer: CardInstance = {
  id: "hand-hammer",
  name: "Hand Hammer",
  tags: ["Equipment"],
  text: "[Equip] [Calm] (+1 [M]) I have +2 [M] while I'm at a battlefield with exactly one other unit you control.",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  keywords: [],
  attachment: {
    mightBonus: 1,
    abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 2 }, { when: "othersHereExactly", count: 1 })],
  },
  abilities: [equip(cost(0, "calm", 1))],
};
