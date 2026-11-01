/**
 * Collection cards: fury-rad. Fury cards from Radiance (RAD). See
 * runs/card-todo/fury-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/fury-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/fury-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked with that date; the rest from the Core Rules the engine cites.
 */
import {
  activated,
  additionalCost,
  banishTopToPlay,
  channel,
  chosenCost,
  createToken,
  dealDamage,
  discardCost,
  draw,
  entersReady,
  exhaust,
  exhaustSelf,
  heal,
  kill,
  mode,
  modifyMight,
  onSource,
  paidAdditionalCost,
  passive,
  playThisFromTrashFor,
  ready,
  recall,
  restrict,
  seq,
  showedOff,
  showOff,
} from "../builders.js";
import type { CardInstance, Cost } from "../state.js";

export type { CardInstance };

/** Energy, and Power pips of Fury (R135.2.e.6.c: a one-domain card's [C]). */
const cost = (energy: number, power = 0): Cost => ({
  energy,
  power: power > 0 ? { fury: power } : {},
  anyPower: 0,
});

const played = { on: "unitPlayed", subject: "self" } as const;

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const amateurDemolitionist: CardInstance = {
  id: "amateur-demolitionist",
  name: "Amateur Demolitionist",
  tags: ["Bandle City", "Yordle"],
  text: "When you play me, play a Bomb gear token to a battlefield.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["fury"],
  keywords: [],
  // R187.12 (2026-10-09) — the Bomb has [Deploy], so its controller picks
  // any battlefield for it (R830.1.b).
  abilities: [{ kind: "triggered", trigger: played, effect: createToken("bomb") }],
};

export const bilgewaterTracker: CardInstance = {
  id: "bilgewater-tracker",
  name: "Bilgewater Tracker",
  tags: ["Bilgewater"],
  text: "When you play me, deal 1 to each of up to 2 units.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R355.13 — "up to 2": each may be declined, and the second is a
      // different unit from the first.
      kind: "triggered",
      trigger: played,
      targeting: { filters: [{ type: "unit", optional: true }, { type: "unit", optional: true, notChosen: 0 }] },
      effect: seq(dealDamage(1, 0), dealDamage(1, 1)),
    },
  ],
};

export const lingeringAnimus: CardInstance = {
  id: "lingering-animus",
  name: "Lingering Animus",
  tags: ["Shadow Isles", "Spirit"],
  text: "I enter ready if a friendly unit or gear died this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["fury"],
  keywords: [],
  // R369.3 — a conditional "I enter ready"; gear deaths are tallied beside
  // the units' (`orGear`).
  abilities: [entersReady({ kind: "friendlyDiedThisTurn", orGear: true })],
};

export const warScout: CardInstance = {
  id: "war-scout",
  name: "War Scout",
  tags: ["Demacia", "Yordle"],
  text: "[Accelerate] When you play me, give a unit +2 [M] this turn.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["fury"],
  // R805 — [Accelerate]'s [1][C] is [1][Fury] on a Fury unit.
  keywords: ["accelerate"],
  abilities: [
    {
      kind: "triggered",
      trigger: played,
      targeting: { filters: [{ type: "unit" }] },
      effect: modifyMight(2, "thisTurn"),
    },
  ],
};

export const antagonisticApparatus: CardInstance = {
  id: "antagonistic-apparatus",
  name: "Antagonistic Apparatus",
  tags: ["Bandle City", "Yordle", "Mech"],
  text: "I enter ready. When you play me, play a ready 3 [M] Mech unit token here.",
  type: "unit",
  cost: cost(6, 1),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    entersReady(),
    // R184.1 / R184.2 — the effect says how ("ready") and where ("here",
    // the place I was played to) the token enters.
    { kind: "triggered", trigger: played, effect: createToken("mech", 1, { ready: true, to: "sourceLocation" }) },
  ],
};

export const incorrigibleConstruct: CardInstance = {
  id: "incorrigible-construct",
  name: "Incorrigible Construct",
  tags: ["Piltover", "Mech"],
  text: "[Show Off] a Mech. I enter ready if you showed off.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["fury"],
  keywords: [],
  // R832 (2026-10-09) — a Mech revealed from hand or another friendly Mech
  // picked on the board; R832.1.c.1, "if you showed off", read as it enters.
  abilities: [showOff({ tag: "Mech" }), entersReady(showedOff)],
};

export const shimmeringSwimmer: CardInstance = {
  id: "shimmering-swimmer",
  name: "Shimmering Swimmer",
  tags: ["Bilgewater"],
  text: "You may kill a friendly unit or gear as an additional cost to play me. When you play me, if you paid the additional cost, deal 2 to a unit.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R356.2.b — an optional additional cost naming what it kills (R355.1).
    additionalCost(chosenCost("kill", { type: "unit", orType: "gear", controller: "friendly" })),
    // R205 — "if you paid the additional cost" asks whether it happened.
    {
      kind: "triggered",
      trigger: played,
      requires: paidAdditionalCost,
      targeting: { filters: [{ type: "unit" }] },
      effect: dealDamage(2, 0),
    },
  ],
};

export const akaliBrash: CardInstance = {
  id: "akali-brash",
  name: "Akali, Brash",
  supertypes: ["champion"],
  tags: ["Akali", "Ionia"],
  text: "The first time I move each turn, [Add] [1][A]. The second time I move each turn, banish the top card of your Main Deck. Until your next Ending Phase, you may play that card.",
  type: "unit",
  cost: cost(5, 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    // "The first time … each turn": the move count this turn (cleared in the
    // Expiration Step) is exactly 1, as Yasuo, Windrider's "third time" is 3.
    // R430.2 / R430.2.a (2026-10-09): an Add resolves as it triggers, off the
    // chain and with no priority passed (tasks.ts `addsAtOnce`).
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      requires: { kind: "sourceMovesThisTurn", count: 1 },
      effect: seq({ op: "addEnergy", amount: 1 }, { op: "addPower", domain: "any", amount: 1 }),
    },
    {
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self" },
      requires: { kind: "sourceMovesThisTurn", count: 2 },
      effect: banishTopToPlay(),
    },
  ],
};

export const coalescedEnergy: CardInstance = {
  id: "coalesced-energy",
  name: "Coalesced Energy",
  tags: ["Shurima"],
  text: "At the end of your turn, recycle all your runes, then channel 4 runes exhausted.",
  type: "unit",
  cost: cost(4, 2),
  might: 4,
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R317 — "at the end of your turn" is the start of its controller's
      // Ending Phase. R417.1.b (2026-10-09): runes recycle to the rune deck;
      // R431 (2026-10-09): channel from its top.
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "ending", subject: "controller" },
      effect: seq({ op: "recycleRune", all: true }, channel(4, { exhausted: true })),
    },
  ],
};

export const drakehoundPackmaster: CardInstance = {
  id: "drakehound-packmaster",
  name: "Drakehound Packmaster",
  tags: ["Noxus"],
  text: "When you play me, reveal the top card of each opponent's Main Deck. Choose one and banish it, then play it, ignoring its cost. Recycle the rest.",
  type: "unit",
  cost: cost(9, 2),
  might: 9,
  domains: ["fury"],
  keywords: [],
  // Blind Fury's effect, word for word: the chosen card is played by you as
  // this resolves (a unit to a place you choose, R355.2; a spell with a free
  // play at any timing), and stays its owner's card (R56).
  abilities: [{ kind: "triggered", trigger: played, effect: { op: "revealOpponentsTopToPlay" } }],
};

export const firebrandRaider: CardInstance = {
  id: "firebrand-raider",
  name: "Firebrand Raider",
  tags: ["Freljord"],
  text: "I enter ready. When you play me, ready all enemy units. Other units enter ready. Units don't ready during the Awaken Phase.",
  type: "unit",
  cost: cost(6, 1),
  might: 6,
  domains: ["fury"],
  keywords: [],
  abilities: [
    entersReady(),
    {
      kind: "triggered",
      trigger: played,
      effect: { op: "eachUnitHere", anywhere: true, controller: "enemy", effect: ready(0) },
    },
    // R369.3 — every other unit's entry, whoever plays it.
    { kind: "entryReplacement", ready: true, forOtherUnits: true },
    // R315.1 — the Awaken Phase's readying, for every unit; spells and
    // abilities may still ready them.
    restrict({ what: "beReadied", source: "awaken" }, { target: "allUnits" }),
  ],
};

export const mordekaiserTwiceSlain: CardInstance = {
  id: "mordekaiser-twice-slain",
  name: "Mordekaiser, Twice Slain",
  supertypes: ["champion"],
  tags: ["Mordekaiser", "Noxus", "Spirit"],
  text: "[Accelerate] [Assault 3] Once each turn, if I would die, you may kill a friendly unit to heal me, exhaust me, and recall me instead.",
  type: "unit",
  cost: cost(7, 1),
  might: 5,
  assault: 3,
  domains: ["fury"],
  keywords: ["accelerate", "assault"],
  abilities: [
    {
      // R369, R371.1 ("once each turn"), R371.2 ("you may"): its controller
      // is asked which friendly unit to kill, or none (R372's prompt). A unit
      // other than me: killing me cannot stop me dying.
      kind: "replacement",
      on: "dies",
      scope: { target: "self" },
      oncePerTurn: true,
      killToApply: { type: "unit", controller: "friendly", excludeSource: true },
      instead: seq(heal(0), exhaust(0), recall(0)),
    },
  ],
};

export const ekkoRevolutionary: CardInstance = {
  id: "ekko-revolutionary",
  name: "Ekko, Revolutionary",
  supertypes: ["champion"],
  tags: ["Ekko", "Zaun"],
  text: "I enter ready. [Assault] [Action][>] Discard 1, [1][Fury]: Banish me, then play me to your base, ignoring my cost.",
  type: "unit",
  cost: cost(5, 1),
  might: 4,
  domains: ["fury"],
  keywords: ["assault"],
  abilities: [
    entersReady(),
    // R806 — an [Action] ability. R428 (2026-10-09) banish, then R420.3's
    // play: a new object (R124), so it enters ready again by its own text.
    // Radiance FAQ (2026-10-26), item 14: "your base" is the activator's, and
    // a player who took him with Possession controls him when he comes back.
    activated(
      [discardCost(1), { kind: "pay", cost: cost(1, 1) }],
      onSource({ op: "banishThenPlay", targetIndex: 0, toBase: true, byController: true }),
      "action",
    ),
  ],
};

export const ziggsShortFused: CardInstance = {
  id: "ziggs-short-fused",
  name: "Ziggs, Short-Fused",
  supertypes: ["champion"],
  tags: ["Ziggs", "Zaun", "Yordle"],
  text: "When you play me, play a Bomb gear token to a battlefield. Abilities of friendly gear deal 1 Bonus Damage.",
  type: "unit",
  cost: cost(5, 1),
  might: 5,
  domains: ["fury"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: played, effect: createToken("bomb") },
    // R712 — Bonus Damage, only for damage a friendly gear's ability deals
    // (a Bomb's Deathknell among them).
    passive({ target: "self" }, { layer: "ability", op: "bonusDamage", amount: 1, gearAbilities: true }),
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const brawl: CardInstance = {
  id: "brawl",
  name: "Brawl",
  text: "[Action] Give a unit [Assault] this turn equal to its Might.",
  type: "spell",
  cost: cost(3, 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      // R807 — Assault is a value keyword; its value here is the unit's
      // Might as this resolves (R477.3.b).
      ...activated([], { op: "grantKeywordFor", keyword: "assault", duration: "thisTurn", targetIndex: 0, equalToMight: true }, "action"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const scorchedEarth: CardInstance = {
  id: "scorched-earth",
  name: "Scorched Earth",
  text: "[Action] Deal 5 damage split among units at a single battlefield.",
  type: "spell",
  cost: cost(4, 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      // R355.14 — split: placed a point at a time on resolution, as Volibear's
      // and Alpha Strike's are (see the survey), every point at the
      // battlefield where the first went.
      ...activated(
        [],
        { op: "splitDamage", targetIndex: 0, amount: 5, among: { type: "unit", location: "battlefield" }, oneBattlefield: true },
        "action",
      ),
    },
  ],
};

export const rallyForWar: CardInstance = {
  id: "rally-for-war",
  name: "Rally for War",
  text: "Choose an occupied enemy battlefield. Play three 1 [M] Recruit unit tokens there.",
  type: "spell",
  cost: cost(3, 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    {
      // R170.11.a — occupied: a unit is there; enemy: an opponent controls
      // it. R185.2.a — the tokens are played there, so they contest it
      // (R190.3.a.1) and the cleanup stages the combat.
      ...activated([], { op: "createToken", token: "recruit", count: 3, atTargetIndex: 0 }),
      targeting: { filters: [{ type: "battlefield", occupiedEnemy: true }] },
    },
  ],
};

export const forbiddenTechnique: CardInstance = {
  id: "forbidden-technique",
  name: "Forbidden Technique",
  text: "Ready a unit. When you play a card with Energy cost [7] or more, you may play this from your trash for [1][Fury][Fury]. Then banish this.",
  type: "spell",
  cost: cost(2),
  domains: ["fury"],
  keywords: [],
  abilities: [
    { ...activated([], ready(0)), targeting: { filters: [{ type: "unit" }] } },
    // R356.1.a — an alternate base cost for this card alone, from the trash;
    // the official erratum (2026-10-09) reads "Then banish this."
    {
      kind: "triggered",
      fromTrash: true,
      trigger: { on: "cardPlayed", subject: "friendly", minEnergy: 7 },
      effect: playThisFromTrashFor(cost(1, 2), { banish: true }),
    },
  ],
};

export const lostToTheSands: CardInstance = {
  id: "lost-to-the-sands",
  name: "Lost to the Sands",
  text: "[Action] Choose one: Deal 4 to a unit at a battlefield. Kill a gear.",
  type: "spell",
  cost: cost(3, 1),
  domains: ["fury"],
  keywords: ["action"],
  abilities: [
    {
      // "Choose one" is chosen as it is played, with each arm's own target.
      ...activated([], dealDamage(4, 0), "action"),
      modes: [
        mode(dealDamage(4, 0), { filters: [{ type: "unit", location: "battlefield" }] }),
        mode(kill(0), { filters: [{ type: "gear" }] }),
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const bannerOfConquest: CardInstance = {
  id: "banner-of-conquest",
  name: "Banner of Conquest",
  tags: ["Device"],
  text: "[Deploy] Friendly units here have [Assault].",
  type: "gear",
  cost: cost(1, 1),
  domains: ["fury"],
  // R830 (2026-10-09) — played only to a battlefield, killed when an
  // opponent holds there.
  keywords: ["deploy"],
  abilities: [passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "assault" })],
};

export const runebladeAnvil: CardInstance = {
  id: "runeblade-anvil",
  name: "Runeblade Anvil",
  // The gallery prints the kill cost "[2][Chaos]": its [C] rendered with the
  // wrong domain, as it also listed this card as Chaos (radiance-overrides
  // .json). [C] is this card's own domain (radiance-rules-update.md), and
  // piltoverarchive prints "[2] [Fury]".
  text: "When you play this or when this leaves the board, banish the top card of your Main Deck. Until your next Ending Phase, you may play that card. [2][Fury], [Exhaust]: Kill this.",
  type: "gear",
  cost: cost(1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    { kind: "triggered", trigger: played, effect: banishTopToPlay() },
    // "When this leaves the board": by dying, a return, a banish (R124).
    { kind: "triggered", trigger: { on: "leftBoard", subject: "self" }, effect: banishTopToPlay() },
    activated([{ kind: "pay", cost: cost(2, 1) }, exhaustSelf], { op: "killSelf" }),
  ],
};

export const detonationAmplifier: CardInstance = {
  id: "detonation-amplifier",
  name: "Detonation Amplifier",
  tags: ["Device"],
  text: "[Deploy] When you play this, you may kill another friendly unit or gear to draw 1. Friendly [Deathknell] effects here trigger an additional time.",
  type: "gear",
  cost: cost(4, 1),
  domains: ["fury"],
  keywords: ["deploy"],
  abilities: [
    {
      // R383.3.b — "you may kill … to draw 1": the kill is the trigger's cost.
      kind: "triggered",
      trigger: played,
      optional: true,
      costs: [chosenCost("kill", { type: "unit", orType: "gear", controller: "friendly", excludeSource: true })],
      effect: draw(1),
    },
    // R808 — a Deathknell of a friendly unit or gear dying here.
    { kind: "triggerEcho", on: "deathknellHere" },
  ],
};

export const whirlingTwirligig: CardInstance = {
  id: "whirling-twirligig",
  name: "Whirling Twirligig",
  text: "[Exhaust]: Play a Gold gear token exhausted. Kill a friendly gear, [Exhaust]: Play a 1 [M] Recruit unit token. Kill a friendly unit, [Exhaust]: Play a 3 [M] Mech unit token.",
  type: "gear",
  cost: cost(4, 1),
  domains: ["fury"],
  keywords: [],
  abilities: [
    // R187 — a Gold gear token enters exhausted here, as its makers say.
    activated([exhaustSelf], createToken("gold")),
    // R185.2.a — a unit token with no place named goes where its controller
    // chooses: their base or a battlefield they control.
    activated([chosenCost("kill", { type: "gear", controller: "friendly" }), exhaustSelf], createToken("recruit")),
    activated([chosenCost("kill", { type: "unit", controller: "friendly" }), exhaustSelf], createToken("mech")),
  ],
};
