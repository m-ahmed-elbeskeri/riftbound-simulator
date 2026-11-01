import {
  activated,
  alternativeHideCost,
  attachSelf,
  banishThenReplay,
  createToken,
  dealDamage,
  dealDamagePerRevealed,
  draw,
  exhaustSelf,
  hideIgnoringCosts,
  mightPerUnit,
  modifyMight,
  moveUnit,
  playedFrom,
  recycleRevealed,
  returnFromTrash,
  returnToHand,
  reveal,
  seq,
} from "../builders.js";
import type { Ability } from "../abilities.js";
import { FREE } from "../cost.js";
import type { CardInstance, Cost, Domain } from "../state.js";

/**
 * Deck 6 — **Swift Scout** (Teemo, Mind / Chaos). A [Hidden] list: most of
 * what it plays can be hidden, and the legend and the signature spell both
 * change what hiding costs. Cards already authored for another list (Evelynn,
 * Tideturner, Switcheroo, Keeper of Masks, Sprite Call) are imported by
 * `index.ts` rather than written twice.
 *
 * Not authored, because the engine cannot say them faithfully yet: Smoke and
 * Mirrors (two choices tied to *different* locations, gated on [Temporary]),
 * Tornado Warrior (empowering something other than the source), Pack of
 * Wonders (returning a facedown card, which is not a permanent) and Ava
 * Achiever (playing a card from hand in the middle of a trigger).
 */

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

export const swiftScout: CardInstance = {
  id: "swift-scout",
  name: "Swift Scout",
  tags: ["Teemo"],
  text: "You may pay [1] to hide a card with [Hidden] instead of [A]. [1], [T]: Put a Teemo unit you own into your hand from your Champion Zone or the board.",
  type: "legend",
  cost: FREE,
  keywords: [],
  domains: ["mind", "chaos"],
  abilities: [
    // R811.1.b's Hide cost is "[A]"; this is an alternative to it, which the
    // hide action opts into rather than a discount applied behind its back.
    alternativeHideCost(cost(1)),
    {
      kind: "activated",
      timing: "default",
      // R107.4.c — the Legend has no permanent, so [T] exhausts the player's
      // Legend Zone state; `exhaustSelf` already reads it that way.
      costs: [{ kind: "pay", cost: cost(1) }, exhaustSelf],
      targeting: {
        // "…you own" is read as "you control": the two only part company
        // under a control-changing effect, and nothing in this pool takes a
        // Teemo. R108.3.d's Champion Zone is the other place it may come from.
        filters: [
          { type: "unit", tag: "Teemo", controller: "friendly", orChampionZone: true },
        ],
      },
      effect: returnToHand(0),
    },
  ],
};

export const teemoScout: CardInstance = {
  id: "teemo-scout",
  name: "Teemo, Scout",
  supertypes: ["champion"],
  tags: ["Yordle", "Teemo", "Bandle City"],
  text: "[Hidden] When you play me, give me +3 [M] this turn.",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      // R811.3 — played from hand or from facedown, it is played either way.
      trigger: { on: "unitPlayed", subject: "self" },
      targetsSubject: true,
      effect: modifyMight(3, "thisTurn"),
    },
  ],
};

/**
 * "Reveal the top 5 … Deal 1 to an enemy unit here for each card with
 * [Hidden], then recycle them." The unit is chosen as the trigger finalizes
 * (R355.5) and takes all of it: the reveal has not happened yet, so the number
 * of hits is not known when the choice is made. Choosing a unit per hit would
 * need a pause per card; with one enemy unit here — the usual case — the two
 * readings agree.
 */
const strategistEffect = seq(
  reveal("mainDeck", 5),
  // R711 — cards in a Main Deck are read on printed values.
  dealDamagePerRevealed(1, "hidden", 0),
  // R416.1 — "recycle them": the revealed cards go to the bottom.
  recycleRevealed(),
);

const strategistTargeting = {
  // "choose an enemy unit here", erratad to a required choice: with nobody to
  // hit the ability does not reach the chain (R355.8; Spiritforged FAQ,
  // 2026-01-14, on Janna, Savior), so nothing is revealed or recycled.
  filters: [{ type: "unit" as const, controller: "enemy" as const, atSource: true as const }],
};

export const teemoStrategist: CardInstance = {
  id: "teemo-strategist",
  name: "Teemo, Strategist",
  supertypes: ["champion"],
  tags: ["Yordle", "Teemo", "Bandle City"],
  text: "[Hidden] When I defend, choose an enemy unit here and reveal the top 5 cards of your Main Deck. Deal 1 to that unit for each card with [Hidden] revealed this way, then recycle the revealed cards.",
  type: "unit",
  cost: cost(2, "mind", 1),
  might: 2,
  domains: ["mind"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      // R464.2.e — "when I defend" is gaining the defender designation.
      trigger: { on: "designated", subject: "self", designation: "defender" },
      targeting: strategistTargeting,
      effect: strategistEffect,
    },
    // The errata (2025-10-21) removed "or I'm played from [Hidden]".
  ],
};

export const guerillaWarfare: CardInstance = {
  id: "guerilla-warfare",
  name: "Guerilla Warfare",
  supertypes: ["signature"],
  tags: ["Teemo"],
  text: "Return up to two cards with [Hidden] from your trash to your hand. You can hide cards ignoring costs this turn.",
  type: "spell",
  // The printed Power pip is a Mind/Chaos hybrid. `Cost` has no hybrid, so it
  // is [A]: identical inside this deck's identity, where every rune is one of
  // the two.
  cost: { energy: 2, power: {}, anyPower: 1 },
  domains: ["mind", "chaos"],
  keywords: [],
  abilities: [
    activated(
      [],
      seq(
        // R711 — the trash is read on printed keywords.
        returnFromTrash(2, "hidden"),
        // R811.1.b's [A] waived for the rest of the turn. A permission, so it
        // rides the player like Fizz's "you may play a spell from your trash".
        hideIgnoringCosts("thisTurn"),
      ),
    ),
  ],
};

export const blastconeFae: CardInstance = {
  id: "blastcone-fae",
  name: "Blastcone Fae",
  tags: ["Fae", "Bandle City"],
  text: "[Hidden] When you play me, give a unit -2 [M] this turn, to a minimum of 1 [M].",
  type: "unit",
  cost: cost(2, "mind", 1),
  might: 2,
  domains: ["mind"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit" }] },
      // R477.3.b — the minimum is applied once, now, and remembered.
      effect: modifyMight(-2, "thisTurn", { min: 1 }),
    },
  ],
};

export const consultThePast: CardInstance = {
  id: "consult-the-past",
  name: "Consult the Past",
  text: "[Hidden] [Reaction] Draw 2.",
  type: "spell",
  cost: cost(4),
  domains: ["mind"],
  keywords: ["hidden", "reaction"],
  abilities: [activated([], draw(2), "reaction")],
};

export const emberMonk: CardInstance = {
  id: "ember-monk",
  name: "Ember Monk",
  tags: ["Bandle City"],
  text: "When you play a card from [Hidden], give me +2 [M] this turn.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["chaos"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // "a card" — unit, gear or spell, each of which R811.1.b plays from a
      // Facedown Zone.
      trigger: { on: "cardPlayed", subject: "friendly", fromFacedown: true },
      // "give me" — the source, which the condition does not name.
      targetsSource: true,
      effect: modifyMight(2, "thisTurn"),
    },
  ],
};

export const fightOrFlight: CardInstance = {
  id: "fight-or-flight",
  name: "Fight or Flight",
  text: "[Hidden] [Action] Move a unit from a battlefield to its base.",
  type: "spell",
  cost: cost(2),
  domains: ["chaos"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      // R420 — a move as an effect. "Its base" is its controller's.
      effect: moveUnit("base", 0),
    },
  ],
};

export const wagesOfPain: CardInstance = {
  id: "wages-of-pain",
  name: "Wages of Pain",
  text: "[Hidden] [Action] Deal 3 to a unit at a battlefield. Play a Gold gear token exhausted.",
  type: "spell",
  cost: cost(3),
  domains: ["mind"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      kind: "activated",
      timing: "action",
      costs: [],
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      // R184.1 — a token enters exhausted unless the effect says ready, which
      // is what "exhausted" here restates.
      effect: seq(dealDamage(3, 0), createToken("gold", 1)),
    },
  ],
};

export const temporalBreach: CardInstance = {
  id: "temporal-breach",
  name: "Temporal Breach",
  text: "[Hidden] Banish a unit, then its owner plays it to the same location, ignoring its cost.",
  type: "spell",
  cost: cost(2, "mind", 1),
  domains: ["mind"],
  keywords: ["hidden"],
  abilities: [
    {
      kind: "activated",
      timing: "default",
      costs: [],
      targeting: { filters: [{ type: "unit" }] },
      // R427 then R359.2.c — Thrill of the Hunt's banish-and-play, with the
      // destination fixed to where it stood rather than chosen.
      effect: banishThenReplay(0),
    },
  ],
};

export const spiderling: CardInstance = {
  id: "spiderling",
  name: "Spiderling",
  tags: ["Shadow Isles", "Spider"],
  // "Your deck can have any number of cards named Spiderling": R103.2.b's
  // limit is lifted for this name (`anyNumberInDeck`).
  anyNumberInDeck: true,
  text: "[Hidden] I have +1 [M] for each other unit you control here with my name. Your deck can have any number of cards named Spiderling.",
  type: "unit",
  cost: cost(3),
  might: 1,
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    mightPerUnit(1, {
      controller: "friendly",
      here: true,
      excludeSelf: true,
      sameName: true,
    }),
  ],
};

const edgeOfNightAttach: Ability = {
  kind: "triggered",
  trigger: { on: "unitPlayed", subject: "self" },
  requires: playedFrom("facedown"),
  // "a unit you control here" — R811.1.d.1 plays it to the battlefield it was
  // hidden at, so "here" is that battlefield. It is read off the play rather
  // than off the gear, because R149.3's cleanup has recalled an unattached
  // gear to base before this trigger chooses.
  targeting: {
    filters: [{ type: "unit", controller: "friendly", atEventLocation: true }],
  },
  effect: attachSelf(0),
};

export const edgeOfNight: CardInstance = {
  id: "edge-of-night",
  name: "Edge of Night",
  tags: ["Equipment"],
  text: "[Hidden] When you play this from face down, attach it to a unit you control (here). [Equip] [Chaos]",
  type: "gear",
  cost: cost(3),
  domains: ["chaos"],
  keywords: ["hidden"],
  abilities: [
    edgeOfNightAttach,
    {
      kind: "activated",
      timing: "default",
      // R818.1.c.2 — "[Cost]: Attach this gear to a unit you control."
      costs: [{ kind: "pay", cost: cost(0, "chaos", 1) }],
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: attachSelf(0),
    },
  ],
  // R718.3/R718.4 — the Might Bonus goes to the host.
  attachment: { mightBonus: 2, keywords: [] },
};
