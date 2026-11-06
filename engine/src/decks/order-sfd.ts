/**
 * Order cards from Spiritforged (SFD) that no built-in deck list uses.
 * Registered in `collection.ts`; `tests/order-sfd.test.ts` fires every ability
 * here and records it in the ledger (`tests/ledger/order-sfd.ts`). Card text is
 * the current Riot wording, errata included (`runs/card-todo/order-sfd.json`).
 */
import {
  activated,
  additionalCost,
  addEnergy,
  attachSelf,
  buff,
  chosenCost,
  createToken,
  draw,
  entersReady,
  exhaust,
  heal,
  kill,
  modifyMight,
  passive,
  ready,
  recall,
  repeat,
  replacesDeath,
  seq,
  ifThen,
} from "../builders.js";
import type { Ability, Effect } from "../abilities.js";
import type { TriggeredAbility } from "../triggers.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});
const ORDER: Cost = cost(0, "order", 1);
const played = { on: "unitPlayed", subject: "self" } as const;
const deathknell = { on: "permanentKilled", subject: "self" } as const;

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (price: Cost, extra: { kill?: true } = {}): Ability => ({
  kind: "activated",
  timing: "default",
  costs: [
    { kind: "pay", cost: price },
    // Blade of the Ruined King — "[Equip] — [Order], Kill a friendly unit".
    ...(extra.kill === true ? [chosenCost("kill", { type: "unit", controller: "friendly" })] : []),
  ],
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
  effect: attachSelf(0),
});

/** "Play N Gold gear tokens exhausted." Tokens enter exhausted here (R184.1). */
const gold = (count: number): Effect => createToken("gold", count);

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const azirSovereign: CardInstance = {
  id: "azir-sovereign",
  name: "Azir, Sovereign",
  supertypes: ["champion"],
  tags: ["Bird", "Azir", "Shurima"],
  text: "[Accelerate] When I attack, you may move any number of your token units to this battlefield.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: ["accelerate"],
  abilities: [
    {
      // Moved as the trigger resolves; R323.2's cleanup then makes them
      // attackers like any unit of the attacker's standing there.
      kind: "triggered",
      trigger: { on: "designated", subject: "self", designation: "attacker" },
      optional: true,
      effect: { op: "moveFriendlyTokensHere" },
    },
  ],
};

export const corinaVeraza: CardInstance = {
  id: "corina-veraza",
  name: "Corina Veraza",
  tags: ["Zaun"],
  text: "[Accelerate] When I move to a battlefield, play three 1 [M] Recruit unit tokens here.",
  type: "unit",
  cost: cost(7, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: ["accelerate"],
  abilities: [
    // "Here" is the battlefield she moved to, noted as she arrived (R359.3.f.3).
    { kind: "triggered", trigger: { on: "unitMoved", subject: "self", to: "battlefield" }, effect: createToken("recruit", 3, { to: "eventLocation" }) },
  ],
};

export const eminentBenefactor: CardInstance = {
  id: "eminent-benefactor",
  name: "Eminent Benefactor",
  tags: ["Piltover"],
  text: "When I hold, play two Gold gear tokens exhausted.",
  type: "unit",
  cost: cost(6),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: { on: "battlefieldScored", subject: "here", method: "hold" }, effect: gold(2) }],
};

export const fioraWorthy: CardInstance = {
  id: "fiora-worthy",
  name: "Fiora, Worthy",
  supertypes: ["champion"],
  tags: ["Fiora", "Demacia"],
  text: "When a unit you control becomes [Mighty], you may pay [Order] to ready it.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // R709 — the crossing to Might 5 or more. The [Order] follows the "you
      // may", so it is the trigger's base cost (R383.3.b).
      kind: "triggered",
      trigger: { on: "becameMighty", subject: "friendly" },
      optional: true,
      // Two units crossing at once are two triggers, one [Order] each.
      eachEvent: true,
      costs: [{ kind: "pay", cost: ORDER }],
      targetsSubject: true,
      effect: ready(0),
    },
  ],
};

export const glascMixologist: CardInstance = {
  id: "glasc-mixologist",
  name: "Glasc Mixologist",
  tags: ["Zaun"],
  text: "[Deathknell] — You may play a unit with cost no more than [3] and no more than [A] from your trash, ignoring its cost.",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: deathknell,
      optional: true,
      effect: { op: "playFromTrash", maxEnergy: 3, maxPower: 1, ignore: "all" },
    },
  ],
};

export const honestBroker: CardInstance = {
  id: "honest-broker",
  name: "Honest Broker",
  tags: ["Ionia"],
  text: "[Deathknell] — Play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: deathknell, effect: gold(1) }],
};

export const karmaChanneler: CardInstance = {
  id: "karma-channeler",
  name: "Karma, Channeler",
  supertypes: ["champion"],
  tags: ["Karma", "Ionia"],
  text: "[Vision] When you recycle one or more cards to your Main Deck, buff a friendly unit.",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 6,
  domains: ["order"],
  keywords: ["vision"],
  abilities: [
    {
      // Origins errata (2025-10-28): "to your Main Deck". R417.1.b (2026-10-09)
      // recycles a rune to the Rune Deck, and that is `runeRecycled`, not
      // `cardRecycled`, so a rune recycled to pay never fires it.
      kind: "triggered",
      trigger: { on: "cardRecycled", subject: "friendly" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
  ],
};

export const laurentDuelist: CardInstance = {
  id: "laurent-duelist",
  name: "Laurent Duelist",
  tags: ["Demacia"],
  text: "[Assault 2]",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["order"],
  keywords: ["assault"],
  assault: 2,
  abilities: [],
};

export const renataGlascIndustrialist: CardInstance = {
  id: "renata-glasc-industrialist",
  name: "Renata Glasc, Industrialist",
  supertypes: ["champion"],
  tags: ["Renata Glasc", "Zaun"],
  text: "Your tokens enter ready.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: [],
  // R184.1 — how a token enters, said by the board for every token you make.
  abilities: [{ kind: "entryReplacement", ready: true, forFriendlyTokens: true }],
};

export const royalGuard: CardInstance = {
  id: "royal-guard",
  name: "Royal Guard",
  tags: ["Shurima"],
  text: "When you play me, play a 2 [M] Sand Soldier unit token here.",
  type: "unit",
  cost: cost(4),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: createToken("sandSoldier", 1, { to: "sourceLocation" }) }],
};

export const sandshifter: CardInstance = {
  id: "sandshifter",
  name: "Sandshifter",
  tags: ["Shurima"],
  text: "When you play me, kill an enemy unit with 3 [M] or less.",
  type: "unit",
  cost: cost(5, "order", 2),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      targeting: { filters: [{ type: "unit", controller: "enemy", maxMight: 3 }] },
      effect: kill(0),
    },
  ],
};

export const sorakaWanderer: CardInstance = {
  id: "soraka-wanderer",
  name: "Soraka, Wanderer",
  supertypes: ["champion"],
  tags: ["Soraka", "Mount Targon"],
  text: "I must be assigned combat damage last. If another unit you control here would die, if it has less Might than me, instead heal it, exhaust it, and recall it.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 4,
  domains: ["order"],
  // "I must be assigned combat damage last" is [Backline]'s rule (R465.2.c),
  // printed out in full; the keyword is how combat reads it.
  keywords: ["backline"],
  abilities: [
    // R369 — a replacement: the death never happens, so no Deathknell.
    replacesDeath({ target: "friendlyUnits", here: true, weakerThanSource: true }, seq(heal(0), exhaust(0), recall(0))),
  ],
};

export const troveGolem: CardInstance = {
  id: "trove-golem",
  name: "Trove Golem",
  tags: ["Freljord"],
  text: "When you play me, play four Gold gear tokens exhausted.",
  type: "unit",
  cost: cost(8, "order", 2),
  might: 9,
  domains: ["order"],
  keywords: [],
  abilities: [{ kind: "triggered", trigger: played, effect: gold(4) }],
};

export const trustyRamhound: CardInstance = {
  id: "trusty-ramhound",
  name: "Trusty Ramhound",
  tags: ["Dog", "Elite", "Demacia"],
  text: "While you have another unit here, I have +1 [M].",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [passive({ target: "self" }, { layer: "arithmetic", op: "addMight", amount: 1 }, { when: "othersHereAtLeast", count: 1 })],
};

export const undertitan: CardInstance = {
  id: "undertitan",
  name: "Undertitan",
  tags: ["The Void"],
  text: "When you play me, give your other units +2 [M] this turn. As I'm revealed from your deck, [Add] [2].",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      effect: { op: "modifyMightEach", who: "friendly", amount: 2, duration: "thisTurn", excludeSource: true },
    },
    // R369.1 — "as" is applied the moment it is revealed, not on the chain
    // (`revealedFromDeck` in abilities.ts).
    { kind: "triggered", trigger: { on: "revealedFromDeck", subject: "self" }, effect: addEnergy(2) },
  ],
};

export const unsungHero: CardInstance = {
  id: "unsung-hero",
  name: "Unsung Hero",
  tags: ["Elite", "Demacia"],
  text: "[Deathknell] — If I was [Mighty], draw 2.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // R383.2.a.1 — the "if" sits right after the condition, so it gates the
      // trigger. R708 against the Might noted as it died (R323.4).
      kind: "triggered",
      trigger: deathknell,
      requires: { kind: "sourceMightAtLeast", amount: 5 },
      effect: draw(2),
    },
  ],
};

export const xinZhaoVigilant: CardInstance = {
  id: "xin-zhao-vigilant",
  name: "Xin Zhao, Vigilant",
  supertypes: ["champion"],
  tags: ["Demacia", "Xin Zhao"],
  text: "[Tank] I enter ready if you have two or more other units in your base.",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: ["tank"],
  abilities: [entersReady({ kind: "controlsOtherUnits", atLeast: 2, inBase: true })],
};

export const zaunPunk: CardInstance = {
  id: "zaun-punk",
  name: "Zaun Punk",
  tags: ["Zaun"],
  text: "You may kill a friendly gear as an additional cost to play me. When you play me, if you paid the additional cost, kill a gear.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    additionalCost(chosenCost("kill", { type: "gear", controller: "friendly" })),
    {
      // R205 — whether the game action happened, recorded as it was played.
      kind: "triggered",
      trigger: played,
      requires: { kind: "paidAdditionalCost" },
      targeting: { filters: [{ type: "gear" }] },
      effect: kill(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const bloodMoney: CardInstance = {
  id: "blood-money",
  name: "Blood Money",
  text: "[Action] Kill a unit at a battlefield with 2 [M] or less. If it was an enemy unit, play a Gold gear token exhausted. If it was a friendly unit, play two Gold gear tokens exhausted.",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    {
      // Whose it was is asked before the kill takes it off the board.
      ...activated(
        [],
        ifThen(
          { kind: "targetController", who: "enemy" },
          seq(kill(0), gold(1)),
          ifThen({ kind: "targetController", who: "friendly" }, seq(kill(0), gold(2))),
        ),
        "action",
      ),
      targeting: { filters: [{ type: "unit", location: "battlefield", maxMight: 2 }] },
    },
  ],
};

export const bondsOfStrength: CardInstance = {
  id: "bonds-of-strength",
  name: "Bonds of Strength",
  text: "[Reaction] [Repeat] [2] Give two friendly units each +1 [M] this turn.",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    repeat({ energy: 2 }),
    {
      ...activated([], seq(modifyMight(1, "thisTurn", {}, 0), modifyMight(1, "thisTurn", {}, 1)), "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "friendly" }] },
    },
  ],
};

export const deathgrip: CardInstance = {
  id: "deathgrip",
  name: "Deathgrip",
  text: "[Reaction] Kill a friendly unit. If you do, give +[M] equal to its Might to another friendly unit this turn. Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    {
      // The Might is read before the kill and given only if the kill went
      // ahead (R359.3.e.14.b's own example); a unit that can no longer be
      // chosen gives nothing.
      ...activated(
        [],
        seq({ op: "killToGiveMight", killIndex: 0, targetIndex: 1, duration: "thisTurn" }, draw(1)),
        "reaction",
      ),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "friendly" }] },
    },
  ],
};

export const dragUnder: CardInstance = {
  id: "drag-under",
  name: "Drag Under",
  text: "[Action] I cost [2] less to play from anywhere other than your hand. Kill a unit at a battlefield.",
  type: "spell",
  cost: cost(5, "order", 1),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    { kind: "costModifier", reduce: { energy: 2 }, notFromHand: true },
    { ...activated([], kill(0), "action"), targeting: { filters: [{ type: "unit", location: "battlefield" }] } },
  ],
};

export const guards: CardInstance = {
  id: "guards",
  name: "Guards!",
  text: "[Hidden] Play a 2 [M] Sand Soldier unit token. Then do this: You may pay [Order] to ready it.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["hidden"],
  abilities: [
    activated(
      [],
      // R185.2.a — the token is played like a unit: to your base or a
      // battlefield you control (R355.2), or, played from Hidden, to the
      // battlefield it was played from (R811.1.d.5).
      seq(
        { op: "createTokensAtChosen", token: "sandSoldier", count: 1 },
        { op: "mayPayThen", cost: ORDER, then: ready(0), onNewestToken: true },
      ),
    ),
  ],
};

/** Rally the Troops' turn-long trigger: "When a friendly unit is played this turn, buff it." */
const rallyBuff: TriggeredAbility = {
  kind: "triggered",
  // A token unit an effect plays is played too (R185.2.a), and each unit
  // played is buffed, several at once included.
  trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit" },
  eachEvent: true,
  targetsSubject: true,
  effect: buff(0),
};

export const rallyTheTroops: CardInstance = {
  id: "rally-the-troops",
  name: "Rally the Troops",
  text: "[Action] When a friendly unit is played this turn, buff it. Draw 1.",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["action"],
  abilities: [activated([], seq({ op: "grantPlayerTrigger", ability: rallyBuff, duration: "thisTurn" }, draw(1)), "action")],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const altarOfMemories: CardInstance = {
  id: "altar-of-memories",
  name: "Altar of Memories",
  text: "When a friendly unit dies, you may exhaust me to draw 1, then put a card from your hand on the top or bottom of your Main Deck.",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // The exhaust follows the "you may": the trigger's base cost (R383.3.b).
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "friendly", cardType: "unit" },
      optional: true,
      costs: [{ kind: "exhaustSelf" }],
      effect: seq(draw(1), { op: "putFromHandOnDeck" }),
    },
  ],
};

export const bfSword: CardInstance = {
  id: "b-f-sword",
  name: "B.F. Sword",
  tags: ["Equipment"],
  text: "[Equip] [Order] (+3 [M])",
  type: "gear",
  cost: cost(4),
  domains: ["order"],
  keywords: [],
  attachment: { mightBonus: 3 },
  abilities: [equip(ORDER)],
};

export const bladeOfTheRuinedKing: CardInstance = {
  id: "blade-of-the-ruined-king",
  name: "Blade of the Ruined King",
  tags: ["Equipment"],
  text: "[Equip] — [Order], Kill a friendly unit (+4 [M])",
  type: "gear",
  cost: cost(3, "order", 1),
  domains: ["order"],
  keywords: [],
  attachment: { mightBonus: 4 },
  abilities: [equip(ORDER, { kill: true })],
};

export const eyeOfTheHerald: CardInstance = {
  id: "eye-of-the-herald",
  name: "Eye of the Herald",
  tags: ["Equipment"],
  text: "[Equip] [Order] When I move, play a 1 [M] Recruit unit token here.",
  type: "gear",
  cost: cost(1),
  domains: ["order"],
  keywords: [],
  attachment: {
    // R434.1.c — the unit's text now: "I" is the unit, "here" where it went.
    abilities: [{ kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, effect: createToken("recruit", 1, { to: "sourceLocation" }) }],
  },
  abilities: [equip(ORDER)],
};

export const sacredShears: CardInstance = {
  id: "sacred-shears",
  name: "Sacred Shears",
  tags: ["Equipment"],
  text: "[Equip] [Order] (+1 [M]) [Deathknell] — Draw 1.",
  type: "gear",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  // R434.1.c — the unit's Deathknell while attached.
  attachment: { mightBonus: 1, abilities: [{ kind: "triggered", trigger: deathknell, effect: draw(1) }] },
  abilities: [equip(ORDER)],
};

export const vanguardArmory: CardInstance = {
  id: "vanguard-armory",
  name: "Vanguard Armory",
  text: "Exhaust: Play three 1 [M] Recruit unit tokens. (You may play them to different locations.)",
  type: "gear",
  cost: cost(7, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [activated([{ kind: "exhaustSelf" }], { op: "createTokensAtChosen", token: "recruit", count: 3 })],
};
