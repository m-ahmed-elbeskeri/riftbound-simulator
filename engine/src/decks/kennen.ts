import {
  activated,
  addPower,
  anthemMight,
  banish,
  burn,
  createToken,
  delay,
  discard,
  draw,
  empower,
  exhaustSelf,
  flow,
  grantKeywordFor,
  ifThen,
  kill,
  modifyMight,
  playedFrom,
  repeat,
  returnToHand,
  seq,
  stun,
  untargetable,
} from "../builders.js";
import { FREE } from "../cost.js";
import type { CardInstance, Cost, Domain } from "../state.js";

/**
 * Deck 8 — **Heart of the Tempest** (Kennen, Order / Chaos). A trash deck:
 * burn cards into the trash, then play them from there — [Flow] spells,
 * Kennen's conquer grant, The Harrowing, Tail-Cloaked Matriarch and Last
 * Rites — and every card played from somewhere other than the hand empowers
 * the Legend, whose disempower hands a unit [Assault 2].
 *
 * Eleven of its cards were already authored for other lists and are imported
 * by `index.ts` rather than written twice: Traveling Merchant, Ride the Wind,
 * Flash, Fizz, Last Rites and Hard Bargain (Diana); Switcheroo, Star-Crossed,
 * Gust, Tideturner and Rebuke (Vex).
 *
 * Ravenbloom Prefect, Decree of Unity, Lacerate and the second copies of Gust
 * and Salvage are the sideboard, together with Rebuke and Hard Bargain; they
 * are authored so the deck search can see them and are not in the stock list.
 */

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

export const heartOfTheTempest: CardInstance = {
  id: "heart-of-the-tempest",
  name: "Heart of the Tempest",
  tags: ["Yordle", "Kennen"],
  // R133.8.b — Kennen is the Champion Tag; Yordle is a tag like any other.
  championTags: ["Kennen"],
  text: "When you play a card from anywhere other than your hand, empower me. [Action] Disempower me, Exhaust: Give a unit [Assault 2] this turn.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["order", "chaos"],
  abilities: [
    {
      kind: "triggered",
      // R419.1.a — the hand and the Champion Zone are the default zones, and
      // only the first is excluded: Kennen played from his Champion Zone, a
      // [Hidden] card from face down, a [Flow] spell or The Harrowing's unit
      // from the trash all count. R052 — "card" is a Main Deck card, which a
      // token is not, and creating one is not playing a card here anyway.
      trigger: { on: "cardPlayed", subject: "friendly", notFromHand: true },
      // R441.1.c — already Empowered, "nothing additional happens".
      effect: { op: "empowerSelf" },
    },
    {
      kind: "activated",
      // R806.1.c.2 — "[Action][>]": its own turn, or a showdown on anyone's.
      timing: "action",
      // R442.1.a — an unempowered Legend cannot pay "Disempower me"; R107.4.c
      // keeps both its status and its exhausted state on the player.
      costs: [{ kind: "disempowerSelf" }, exhaustSelf],
      targeting: { filters: [{ type: "unit" }] },
      // R807.2 — granted Assault values sum with any the unit already has.
      effect: grantKeywordFor("assault", "thisTurn", 2),
    },
  ],
};

export const kennenStormOfShuriken: CardInstance = {
  id: "kennen-storm-of-shuriken",
  name: "Kennen, Storm of Shuriken",
  supertypes: ["champion"],
  tags: ["Yordle", "Ionia", "Kennen"],
  text: "When you play me, [Burn 2]. When I conquer, give a spell in your trash [Flow] equal to its cost this turn.",
  type: "unit",
  cost: cost(3, "chaos", 1),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R440 — the top 2 of his controller's Main Deck into their trash.
      effect: burn(2),
    },
    {
      kind: "triggered",
      // R471.2.a — a Conquer ability triggers at the battlefield conquered,
      // which for a unit is the one it stands at.
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      // R829.1.c.1 — the alternate cost is the spell's own cost, and R317.2.c
      // ends the grant with the turn.
      effect: { op: "grantFlowFromTrash", duration: "thisTurn" },
    },
  ],
};

export const rhasaTheSunderer: CardInstance = {
  id: "rhasa-the-sunderer",
  name: "Rhasa the Sunderer",
  tags: ["Spirit", "Shadow Isles"],
  text: "I cost [1] less for each card in your trash.",
  type: "unit",
  cost: cost(10, "chaos", 1),
  might: 6,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // R356.4 — an Energy discount per card; R356.6 floors it at zero, and the
    // [Chaos] is never reduced.
    { kind: "costModifier", reduce: { energy: 1 }, perCardInTrash: true },
  ],
};

export const sealOfDiscord: CardInstance = {
  id: "seal-of-discord",
  name: "Seal of Discord",
  text: "Exhaust: [Reaction] [Add] [Chaos]. (Abilities that add resources can't be reacted to.)",
  type: "gear",
  cost: cost(0, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // R429 — an Add ability resolves at once, off the chain, which is how
    // every activated ability resolves here; R444.2.c lets it pay for things.
    activated([exhaustSelf], addPower("chaos", 1), "reaction"),
  ],
};

export const shadowOrderDisciple: CardInstance = {
  id: "shadow-order-disciple",
  name: "Shadow Order Disciple",
  tags: ["Ionia"],
  text: "When I move, you may [Burn 1] to give me +1 [M] this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      // R383.3.a/b — "you may" first, then a cost immediately after it, which
      // is the ability's base cost and paid as it finalizes.
      optional: true,
      costs: [{ kind: "burn", count: 1 }],
      targetsSource: true,
      effect: modifyMight(1, "thisTurn"),
    },
  ],
};

export const lightningRush: CardInstance = {
  id: "lightning-rush",
  name: "Lightning Rush",
  supertypes: ["signature"],
  tags: ["Kennen"],
  text: "Look at the top 3 cards of your Main Deck. You may choose a card from among them and draw it. Put the rest into your trash. [Flow] [2][A]",
  type: "spell",
  cost: cost(1),
  domains: ["order", "chaos"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: {
        op: "lookAtTop",
        count: 3,
        keep: 1,
        rest: "trash",
        optional: true,
      },
    },
    // R829 — from the trash for [2][A] instead, then banished.
    flow({ energy: 2, anyPower: 1 }),
  ],
};

export const tornadoWarrior: CardInstance = {
  id: "tornado-warrior",
  name: "Tornado Warrior",
  tags: ["Yordle", "Bandle City"],
  text: "[Hidden] When you play me from face down, you may empower something here. Disempower it at end of turn.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.2.a.1 — "from face down" is part of the condition.
      requires: playedFrom("facedown"),
      optional: true,
      // "Something here" — a unit or a gear at this battlefield, either side's,
      // itself included. R811.1.d.3 would narrow it here in any case.
      targeting: {
        filters: [{ type: "unit", orType: "gear", atSource: true }],
      },
      effect: seq(
        { op: "empower", targetIndex: 0 },
        // R317.1.a — a delayed effect, with its target frozen now.
        delay("endOfTurn", { op: "disempower", targetIndex: 0 }),
      ),
    },
  ],
};

export const tailCloakedMatriarch: CardInstance = {
  id: "tail-cloaked-matriarch",
  name: "Tail-Cloaked Matriarch",
  tags: ["Ionia"],
  text: "[Empower] [2][Chaos] When I become [Empowered], you may choose a unit in your trash with Energy cost no more than [3] and Power cost no more than [A]. Play it to your base, ignoring its cost.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // R827.1.c.1 — "[2][Chaos]: Empower me. Use only if not Empowered."
    empower({ energy: 2, power: { chaos: 1 } }),
    {
      kind: "triggered",
      // R441.2.a — becoming Empowered is an event, however it happened:
      // its own [Empower], or Tornado Warrior's.
      trigger: { on: "empowered", subject: "self" },
      optional: true,
      // R419.3 — played as this resolves. R356.1.b.1 zeroes both halves of
      // the base cost, and the unit goes to its controller's base.
      effect: {
        op: "playFromTrash",
        maxEnergy: 3,
        maxPower: 1,
        ignore: "all",
        toBase: true,
      },
    },
  ],
};

export const theHarrowing: CardInstance = {
  id: "the-harrowing",
  name: "The Harrowing",
  text: "Play a unit from your trash, ignoring its Energy cost. (You must still pay its Power cost.)",
  type: "spell",
  cost: cost(6, "chaos", 2),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      // R356.1.b.2 — "ignoring its Energy cost" zeroes the Energy only.
      effect: { op: "playFromTrash", ignore: "energy" },
    },
  ],
};

export const salvage: CardInstance = {
  id: "salvage",
  name: "Salvage",
  text: "[Action] You may kill up to one gear. Draw 1.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      // R355.12 — the gear is chosen as the spell is played, independently of
      // the decision to kill it; declining is answering with `NO_TARGET`.
      targeting: { filters: [{ type: "gear", optional: true }] },
      effect: seq(kill(0), draw(1)),
    },
  ],
};

export const treasureHunter: CardInstance = {
  id: "treasure-hunter",
  name: "Treasure Hunter",
  tags: ["Shurima"],
  text: "When I move, play a Gold gear token exhausted.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      // R184.1 — a token enters exhausted unless the effect says otherwise.
      effect: createToken("gold"),
    },
  ],
};

export const existentialDread: CardInstance = {
  id: "existential-dread",
  name: "Existential Dread",
  text: "[Action] [Repeat] [2] [Stun] an attacking enemy unit. If it's already stunned, return it to its owner's hand instead.",
  type: "spell",
  cost: cost(1, "chaos", 1),
  domains: ["chaos"],
  keywords: ["action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: {
        filters: [{ type: "unit", controller: "enemy", designation: "attacker" }],
      },
      // Asked as each execution resolves: R820.2.a lets the repeat choose the
      // same unit, which the first execution has just stunned.
      effect: ifThen({ kind: "targetStunned" }, returnToHand(0), stun(0)),
    },
    repeat({ energy: 2 }),
  ],
};

export const baronNashor: CardInstance = {
  id: "baron-nashor",
  name: "Baron Nashor",
  tags: ["The Void"],
  text: "As you play me, add the Baron Pit battlefield token to the board if it's not there already. If you do, I enter there. I can't be chosen by enemy spells and abilities. Other friendly units have +2 [M].",
  type: "unit",
  cost: cost(10, "chaos", 3),
  might: 12,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    // R369.3 — how he enters, which R369's own example spells out.
    { kind: "entryReplacement", enterAt: "baronPit" },
    untargetable("enemy"),
    // Everywhere, not just here.
    anthemMight(2, false),
  ],
};

export const shadowsOfThePast: CardInstance = {
  id: "shadows-of-the-past",
  name: "Shadows of the Past",
  text: "Return up to 2 units from trashes to their owners' hands.",
  type: "spell",
  cost: cost(3, "chaos", 1),
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      effect: {
        op: "returnFromTrash",
        count: 2,
        cardType: "unit",
        anyTrash: true,
        upTo: true,
      },
    },
  ],
};

export const ezrealProdigy: CardInstance = {
  id: "ezreal-prodigy",
  name: "Ezreal, Prodigy",
  supertypes: ["champion"],
  tags: ["Ezreal", "Piltover"],
  text: "When you play me, discard 1, then draw 2. Optional additional costs you pay cost [1] or [A] less.",
  type: "unit",
  cost: cost(3, "chaos", 1),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R422.4 — an empty hand discards nothing and still draws 2.
      effect: seq(discard(1), draw(2)),
    },
    // R356.4.c — see `OptionalCostDiscountAbility`.
    { kind: "optionalCostDiscount", energy: 1, anyPower: 1 },
  ],
};

export const zaunWarrens: CardInstance = {
  id: "zaun-warrens",
  name: "Zaun Warrens",
  text: "When you conquer here, discard 1, then draw 1.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      effect: seq(discard(1), draw(1)),
    },
  ],
};

export const minefield: CardInstance = {
  id: "minefield",
  name: "Minefield",
  text: "When you conquer here, put the top 2 cards of your Main Deck into your trash.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      // R440.1 — "Burning is the act of moving cards from the top of a
      // player's Main Deck to their trash", which is this sentence exactly.
      effect: burn(2),
    },
  ],
};

export const shadowTemple: CardInstance = {
  id: "shadow-temple",
  name: "Shadow Temple",
  text: "When you hold here, [Burn 3].",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R471.2.b — a Hold ability triggers at the battlefield held.
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      effect: burn(3),
    },
  ],
};

// ---------------------------------------------------------------------------
// The sideboard.
// ---------------------------------------------------------------------------

export const ravenbloomPrefect: CardInstance = {
  id: "ravenbloom-prefect",
  name: "Ravenbloom Prefect",
  tags: ["Noxus"],
  text: "When an opponent plays a gear, you may banish me to banish it.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "enemy", cardType: "gear" },
      // R383.3.b — "banish me" follows the "you may", so it is the cost.
      optional: true,
      costs: [{ kind: "banishSelf" }],
      // "…to banish **it**" — the gear the condition named, not a choice.
      targetsSubject: true,
      effect: banish(0),
    },
  ],
};

export const decreeOfUnity: CardInstance = {
  id: "decree-of-unity",
  name: "Decree of Unity",
  text: "Kill an enemy Chaos unit or gear.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: {
        filters: [
          { type: "unit", orType: "gear", controller: "enemy", domain: "chaos" },
        ],
      },
      effect: kill(0),
    },
  ],
};

export const lacerate: CardInstance = {
  id: "lacerate",
  name: "Lacerate",
  text: "Choose a unit. If it's [Empowered], disempower it. Then kill it if it has 3 [M] or less. [Flow] [4][Order][Order]",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // R442.1.a.1 — disempowering something that is not Empowered does
      // nothing, which is the "if" already. The kill then reads its Might as
      // it stands afterwards.
      effect: seq(
        { op: "disempower", targetIndex: 0 },
        ifThen({ kind: "targetMight", atMost: 3 }, kill(0)),
      ),
    },
    flow({ energy: 4, power: { order: 2 } }),
  ],
};
