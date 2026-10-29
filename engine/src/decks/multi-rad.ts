/**
 * Collection cards: multi-rad. The nine Legends and their signature cards from Radiance (RAD). See
 * runs/card-todo/multi-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/multi-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/multi-rad.ts`).
 *
 * Rule numbers marked (2026-10-09) are from `reference/riftbound-core-rules-2026-10-09.md`;
 * the rulings cited are `reference/radiance-rules-update.md`.
 *
 * Power pips: the card data gives a count, not the pips. One pip on a
 * two-domain card is [A] (mechanic-survey.md, "Two-domain Power").
 */
import type { Ability, AbilityCost } from "../abilities.js";
import type { TriggeredAbility } from "../triggers.js";
import type { CardInstance, Cost } from "../state.js";
import { FREE } from "../cost.js";
import {
  activated,
  addPower,
  buff,
  chosenCost,
  createToken,
  dealDamage,
  delay,
  draw,
  discard,
  empower,
  exhaustSelf,
  grantKeywordFor,
  ifThen,
  lookAtTop,
  mode,
  modifyMight,
  moveUnit,
  mutualDamage,
  onSource,
  onYourTurn,
  returnToHand,
  seq,
} from "../builders.js";

export type { CardInstance };

const energy = (amount: number): Cost => ({ energy: amount, power: {}, anyPower: 0 });
/** One Power pip on a two-domain card: [A]. */
const anyPip = (amount: number, pips = 1): Cost => ({ energy: amount, power: {}, anyPower: pips });
/** [A] alone. */
const A: Cost = { energy: 0, power: {}, anyPower: 1 };

/** R818.1.b — "[Equip] [cost]": attach this to a unit you control. */
const equip = (costs: AbilityCost[]): Ability => ({
  ...activated(costs, { op: "attachSelf", targetIndex: 0 }),
  targeting: { filters: [{ type: "unit", controller: "friendly" }] },
});

// ---------------------------------------------------------------------------
// Ekko.
// ---------------------------------------------------------------------------

/**
 * The text Boy Who Shattered Time gives the next unit: "Kill me at end of
 * turn." radiance-rules-update.md: "at end of turn" means "at the end of this
 * turn", so it is granted for the turn (`nextUnitPlayed` grants last "this
 * turn", layers.ts) and can only ever see this turn's Ending Phase begin
 * (R317.1). It is the unit's own triggered ability, so its "kill me" is a kill
 * a death replacement can replace (Unlicensed Armory, the ruling's example),
 * and R124.1 drops it if the unit leaves the board first.
 */
const KILL_ME_AT_END_OF_TURN: TriggeredAbility = {
  kind: "triggered",
  trigger: { on: "phaseBegan", phase: "ending", subject: "any" },
  effect: { op: "killSelf" },
};

export const boyWhoShatteredTime: CardInstance = {
  id: "boy-who-shattered-time",
  name: "Boy Who Shattered Time",
  tags: ["Ekko"],
  text: "[Empower] [1], Exhaust (Use only if not Empowered.) Disempower me, Exhaust: Reduce the cost of the next unit you play this turn by [2][A] and give it \"Kill me at end of turn.\"",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "mind"],
  abilities: [
    // R827.1.c.1 — "[Empower] [Cost]" is "[Cost]: Empower this. Play only if
    // not Empowered", expanded in `abilitiesOf`; R107.4.c puts the Legend's
    // status on its player.
    empower({ energy: 1 }, exhaustSelf),
    activated(
      [{ kind: "disempowerSelf" }, exhaustSelf],
      seq(
        // R356.4 — a discount waiting for the next unit card played this turn
        // (cleared as the next turn opens); a unit token played first uses it
        // up (`takeNextUnitRiders`).
        { op: "discountNextCard", reduce: { energy: 2, power: {}, anyPower: 1 }, cardType: "unit" },
        { op: "modifyPlayer", modification: { layer: "ability", op: "nextUnitPlayed", grants: [KILL_ME_AT_END_OF_TURN] }, duration: "thisTurn" },
      ),
    ),
  ],
};

export const chronobreak: CardInstance = {
  id: "chronobreak",
  name: "Chronobreak",
  supertypes: ["signature"],
  tags: ["Ekko"],
  text: "As an additional cost to play this, pay any amount of Power. Banish that many units you control, then for each, its owner plays that unit back to the same location or to their base, ignoring its cost. (You choose the order.)",
  type: "spell",
  cost: energy(2),
  domains: ["fury", "mind"],
  keywords: [],
  abilities: [
    activated([], { op: "banishThenReplayMany" }),
    // R356.2.a — mandatory, and its amount is the player's (the play's `payX`).
    { kind: "additionalCost", costs: [], anyAmountOfPower: true },
  ],
};

// ---------------------------------------------------------------------------
// Ziggs.
// ---------------------------------------------------------------------------

export const hexplosivesExpert: CardInstance = {
  id: "hexplosives-expert",
  name: "Hexplosives Expert",
  tags: ["Ziggs"],
  text: "[1][A], Exhaust: Play a Bomb gear token to a battlefield. (It has [Deploy]. When it dies, deal 2 to an enemy there and kill your other Bombs there.)",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "chaos"],
  abilities: [
    // R187.12 (2026-10-09) — the Bomb; R830.1.b: any battlefield, its
    // controller's choice.
    activated([{ kind: "pay", cost: anyPip(1) }, exhaustSelf], createToken("bomb")),
  ],
};

export const hexplosiveMinefield: CardInstance = {
  id: "hexplosive-minefield",
  name: "Hexplosive Minefield",
  supertypes: ["signature"],
  tags: ["Ziggs"],
  text: "[Action] Kill any number of friendly Bomb tokens. At end of turn, play that many Bomb tokens to a single battlefield.",
  type: "spell",
  cost: anyPip(2),
  domains: ["fury", "chaos"],
  keywords: ["action"],
  abilities: [
    activated(
      [],
      {
        op: "killAnyNumber",
        among: { type: "gear", controller: "friendly", named: "Bomb" },
        // R317.1.a — "at end of turn", scheduled; "to a single battlefield"
        // is one choice for them all (`together`). The count is written in.
        then: delay("endOfTurn", createToken("bomb", 0, { together: true })),
      },
      "action",
    ),
  ],
};

// ---------------------------------------------------------------------------
// Mordekaiser.
// ---------------------------------------------------------------------------

export const ironRevenant: CardInstance = {
  id: "iron-revenant",
  name: "Iron Revenant",
  tags: ["Mordekaiser"],
  text: "[Reaction] Banish a unit or gear from your trash, Exhaust: [Add] [A]. Spend this Power only to play units or gear. (Abilities that add resources can't be reacted to.)",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["fury", "order"],
  abilities: [
    activated(
      [{ kind: "chosen", does: "banish", fromTrash: true, trashType: "unit", orTrashType: "gear", count: 1 }, exhaustSelf],
      // R163.2.b — Power of any domain, in a bucket that only buys units or gear.
      addPower("any", 1, { kind: "onlyCardType", cardType: "unit", orCardType: "gear" }),
      "reaction",
    ),
  ],
};

export const realmOfDeath: CardInstance = {
  id: "realm-of-death",
  name: "Realm of Death",
  supertypes: ["signature"],
  tags: ["Mordekaiser"],
  text: "Give an enemy unit -2 [M] this turn and a friendly unit +2 [M] this turn. They deal damage equal to their Mights to each other.",
  type: "spell",
  cost: anyPip(2),
  domains: ["fury", "order"],
  keywords: [],
  abilities: [
    {
      // The Mights are read as the trade happens, after both changes (R710).
      ...activated([], seq(modifyMight(-2, "thisTurn", {}, 0), modifyMight(2, "thisTurn", {}, 1), mutualDamage(0, 1))),
      targeting: { filters: [{ type: "unit", controller: "enemy" }, { type: "unit", controller: "friendly" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Orianna.
// ---------------------------------------------------------------------------

export const ladyOfClockwork: CardInstance = {
  id: "lady-of-clockwork",
  name: "Lady of Clockwork",
  tags: ["Orianna"],
  text: "At the start of your Main Phase, you may pay [1] to choose a friendly gear. It becomes a unit gear with Might equal to its Energy cost until you choose another gear with me.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "mind"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "main", subject: "controller" },
      // R383.3.a / R383.3.b — "you may pay [1]": optional, and its base cost.
      optional: true,
      costs: [{ kind: "pay", cost: energy(1) }],
      // "Choose": a target (radiance-rules-update.md, "Pick"), so the choice is
      // made as the trigger finalizes, which is when the last unit gear stops
      // being one (`decide`, actions.ts).
      targeting: { filters: [{ type: "gear", controller: "friendly" }] },
      effect: { op: "becomeUnitGear", targetIndex: 0 },
    },
  ],
};

/** The Ball — "When you play or move this, choose one —". */
const BALL_MODES = [
  mode(draw(1)),
  // "Deal 2 to enemy units here": every one, nothing chosen (R355.5.a).
  mode({ op: "eachUnitHere", effect: dealDamage(2, 0), controller: "enemy" }),
];

export const theBall: CardInstance = {
  id: "the-ball",
  name: "The Ball",
  supertypes: ["signature"],
  tags: ["Orianna", "Device"],
  text: "[Deploy] (Play this only to a battlefield. When an opponent holds here, kill this.) [Ganking] (While this is a unit, it can move from battlefield to battlefield.) When you play or move this, choose one: Draw 1. Deal 2 to enemy units here.",
  type: "gear",
  cost: anyPip(5),
  domains: ["calm", "mind"],
  // R830 (2026-10-09) — [Deploy]. [Ganking] does nothing while this is not a
  // unit (R144, R810.1.c.3); `standardMove` reads it once Lady of Clockwork
  // has made it one.
  keywords: ["deploy", "ganking"],
  abilities: [
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, modes: BALL_MODES, effect: draw(1) },
    // R830.1.b.2 — moved by an effect (`moveGear`), or by its own Standard
    // Move once it is a unit.
    { kind: "triggered", trigger: { on: "unitMoved", subject: "self" }, modes: BALL_MODES, effect: draw(1) },
  ],
};

// ---------------------------------------------------------------------------
// K'Sante.
// ---------------------------------------------------------------------------

export const prideOfNazumah: CardInstance = {
  id: "pride-of-nazumah",
  name: "Pride of Nazumah",
  tags: ["K'Sante"],
  text: "[1], Exhaust: Give a friendly unit \"I have [Assault] equal to my [Shield]\" this turn. (+1 [M] for each instance of Assault while it's an attacker.)",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "calm"],
  abilities: [
    {
      ...activated(
        [{ kind: "pay", cost: energy(1) }, exhaustSelf],
        { op: "addModifier", targetIndex: 0, modification: { layer: "ability", op: "assaultEqualsShield" }, duration: "thisTurn" },
      ),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const ntofoStrikes: CardInstance = {
  id: "ntofo-strikes",
  name: "Ntofo Strikes",
  supertypes: ["signature"],
  tags: ["K'Sante"],
  text: "[Action] Give a friendly unit [Shield 2] this turn, then deal damage equal to its [Shield] to an enemy unit. (A unit with Shield has +1 [M] for each instance of Shield while it's a defender.)",
  type: "spell",
  cost: anyPip(2),
  domains: ["body", "calm"],
  keywords: ["action"],
  abilities: [
    {
      // R814.2 — "its [Shield]" is the summed Shield Value, the 2 just given
      // included, whether or not it is defending.
      ...activated(
        [],
        seq(grantKeywordFor("shield", "thisTurn", 2, 0), { op: "dealDamage", amount: 0, targetIndex: 1, shieldOf: { targetIndex: 0 } }),
        "action",
      ),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "enemy" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Riven.
// ---------------------------------------------------------------------------

export const theExile: CardInstance = {
  id: "the-exile",
  name: "The Exile",
  tags: ["Riven"],
  text: "Units you play to battlefields you control enter ready.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["calm", "chaos"],
  abilities: [
    // R369.3 — how a unit enters, read off the Legend for every unit its
    // controller plays (tokens included, R185.2.a), where it is entering.
    { kind: "entryReplacement", ready: true, forFriendlyUnits: true, when: { kind: "enteringAtControlledBattlefield" } },
  ],
};

export const bladeOfTheExile: CardInstance = {
  id: "blade-of-the-exile",
  name: "Blade of the Exile",
  supertypes: ["signature"],
  tags: ["Equipment", "Riven"],
  text: "[Equip] [A] or exhaust a friendly unit. (Pay the cost: Attach this to a unit you control.) (+3 [M]) [Ganking]",
  type: "gear",
  cost: anyPip(3),
  domains: ["calm", "chaos"],
  keywords: [],
  attachment: { mightBonus: 3, keywords: ["ganking"] },
  abilities: [
    // "[A] or exhaust a friendly unit": one Equip ability with two costs to
    // choose between, written as two. [Weaponmaster] pays the first (R821.1.c.2),
    // which its [A] reduction makes free anyway.
    equip([{ kind: "pay", cost: A }]),
    equip([chosenCost("exhaust", { type: "unit", controller: "friendly" })]),
  ],
};

// ---------------------------------------------------------------------------
// Seraphine.
// ---------------------------------------------------------------------------

export const starryEyedSongstress: CardInstance = {
  id: "starry-eyed-songstress",
  name: "Starry-Eyed Songstress",
  tags: ["Seraphine"],
  text: "As an additional cost to play a spell, you may exhaust me and three friendly units to reduce the cost of that spell by [2].",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["order", "mind"],
  abilities: [
    {
      // R356.2.b — optional, offered on each spell its controller plays (the
      // play's `payLegend`); the three units are exhausted together, one
      // `exhausted` event (Seraphine, Inspiring's "at the same time").
      kind: "additionalCost",
      optional: true,
      forSpells: true,
      costs: [{ kind: "exhaustLegend" }, chosenCost("exhaust", { type: "unit", controller: "friendly" }, 3)],
      reduce: { energy: 2 },
    },
  ],
};

export const encore: CardInstance = {
  id: "encore",
  name: "Encore",
  supertypes: ["signature"],
  tags: ["Seraphine"],
  text: "Choose two: Deal 2 to a unit. Play two 1 [M] Recruit unit tokens. Give up to two units each +1 [M] this turn. Look at the top 2 cards of your Main Deck, draw 1 and recycle the other.",
  type: "spell",
  cost: anyPip(3),
  domains: ["order", "mind"],
  keywords: [],
  abilities: [
    {
      ...activated([], draw(1)),
      // R355.1 — both arms chosen as it is played, run in printed order.
      chooseModes: 2,
      modes: [
        mode(dealDamage(2, 0), { filters: [{ type: "unit" }] }),
        // R185.2.a — no location named: each to a place its player chooses.
        mode(createToken("recruit", 2)),
        // R355.13 — "up to two": each choice may be declined.
        mode(seq(modifyMight(1, "thisTurn", {}, 0), modifyMight(1, "thisTurn", {}, 1)), {
          filters: [{ type: "unit", optional: true }, { type: "unit", optional: true }],
        }),
        // R416.1 — the other goes to the bottom of the Main Deck.
        mode(lookAtTop(2, 1)),
      ],
    },
  ],
};

// ---------------------------------------------------------------------------
// Evelynn.
// ---------------------------------------------------------------------------

export const agonysEmbrace: CardInstance = {
  id: "agonys-embrace",
  name: "Agony's Embrace",
  tags: ["Evelynn"],
  text: "Once each turn, when you play a card from face down, draw 1. Then, if it's not your turn, discard 1.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "chaos"],
  abilities: [
    {
      // R811.1.b — played out of a Facedown Zone; R383.3.e — once each turn.
      kind: "triggered",
      trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true },
      oncePerTurn: true,
      // "Then, if": asked as it resolves (R383.2.a.1, the clause is in the effect).
      effect: seq(draw(1), ifThen({ kind: "not", of: onYourTurn }, discard(1))),
    },
  ],
};

/** Last Caress — "When you play it, [Buff] it", the next unit's for the turn. */
const BUFF_ME_WHEN_PLAYED: TriggeredAbility = {
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  targetsSource: true,
  effect: buff(0),
};

export const lastCaress: CardInstance = {
  id: "last-caress",
  name: "Last Caress",
  supertypes: ["signature"],
  tags: ["Evelynn"],
  text: "[Reaction] The next unit you play this turn, even from face down, can be played to any battlefield. When you play it, [Buff] it. (Give it a +1 [M] buff if it doesn't have one.)",
  type: "spell",
  cost: energy(2),
  domains: ["body", "chaos"],
  keywords: ["reaction"],
  abilities: [
    activated(
      [],
      // R355.2.b — a permission for that one unit, wherever it is played
      // from (play.ts `nextUnitAnywhere`); its "when you play it" goes to the
      // unit as it enters (`takeNextUnitRiders`, enter.ts), so it triggers off
      // that very play.
      {
        op: "modifyPlayer",
        modification: { layer: "ability", op: "nextUnitPlayed", grants: [BUFF_ME_WHEN_PLAYED], anyBattlefield: true },
        duration: "thisTurn",
      },
      "reaction",
    ),
  ],
};

// ---------------------------------------------------------------------------
// Jarvan IV.
// ---------------------------------------------------------------------------

export const exemplarOfDemacia: CardInstance = {
  id: "exemplar-of-demacia",
  name: "Exemplar of Demacia",
  tags: ["Jarvan IV"],
  text: "When you play a gear with [Deploy], you may exhaust me and pay [A] to move a friendly unit to that battlefield.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["body", "order"],
  abilities: [
    {
      // A Bomb token played counts (R185.2.a); "that battlefield" is where it
      // was played, noted on the trigger (R359.3.f.3).
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "friendly", cardType: "gear", withKeyword: "deploy" },
      optional: true,
      costs: [exhaustSelf, { kind: "pay", cost: A }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: moveUnit("eventLocation", 0),
    },
  ],
};

export const demacianStandard: CardInstance = {
  id: "demacian-standard",
  name: "Demacian Standard",
  supertypes: ["signature"],
  tags: ["Jarvan IV", "Device"],
  text: "[Deploy] (Play this only to a battlefield. When an opponent holds here, kill this.) When one or more friendly units attack here, give one of them +2 [M] this turn. When you hold here, you may return this to its owner's hand.",
  type: "gear",
  cost: anyPip(2),
  domains: ["body", "order"],
  keywords: ["deploy"],
  abilities: [
    {
      // One trigger however many attack (the harvest fires once per batch).
      kind: "triggered",
      trigger: { on: "designated", subject: "friendly", designation: "attacker", here: true },
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true, designation: "attacker" }] },
      effect: modifyMight(2, "thisTurn"),
    },
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      optional: true,
      effect: onSource(returnToHand(0)),
    },
  ],
};
