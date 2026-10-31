/**
 * Collection cards: calm-rad. Calm cards from Radiance (RAD). See
 * runs/card-todo/calm-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/calm-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/calm-rad.ts`).
 *
 * Rules new in Radiance are cited from `riftbound-core-rules-2026-10-09.md`
 * and marked with that date; the rest from the Core Rules the engine cites.
 * The set's card 44, a Calm card, is in no public source yet.
 */
import {
  activated,
  additionalCost,
  buff,
  channel,
  chosenCost,
  counterSpell,
  draw,
  exhaustSelf,
  grantKeywordFor,
  ifThen,
  mode,
  modifyMight,
  moveUnit,
  onSource,
  paidAdditionalCost,
  passive,
  predict,
  ready,
  readyRunes,
  restrictMovement,
  seq,
  showedOff,
  showOff,
  stun,
  whenIBecomeExhausted,
} from "../builders.js";
import type { CardInstance, Cost } from "../state.js";

export type { CardInstance };

/** Energy, and Power pips of Calm (R135.2.e.6.c: a one-domain card's [C]). */
const cost = (energy: number, power = 0): Cost => ({
  energy,
  power: power > 0 ? { calm: power } : {},
  anyPower: 0,
});

// ---------------------------------------------------------------------------
// Gear.
// ---------------------------------------------------------------------------

export const blossomingDreamroot: CardInstance = {
  id: "blossoming-dreamroot",
  name: "Blossoming Dreamroot",
  tags: ["Device"],
  text: "[Deploy] When you win a combat here, draw 1.",
  type: "gear",
  cost: cost(2),
  domains: ["calm"],
  // R830 (2026-10-09) — played only to a battlefield, killed when an opponent
  // holds there; the keyword carries all of it (layers.ts, play.ts).
  keywords: ["deploy"],
  abilities: [
    // R466.3 — "here" is the battlefield the gear stands at; its controller
    // winning the combat there is the gear's "when you win a combat here".
    { kind: "triggered", trigger: { on: "combatWon", subject: "self" }, effect: draw(1) },
  ],
};

export const huntingBlind: CardInstance = {
  id: "hunting-blind",
  name: "Hunting Blind",
  tags: ["Device"],
  text: "[Deploy] When you play this, you may move an enemy unit to this battlefield. Friendly units here have [Shield 2].",
  type: "gear",
  cost: cost(4, 2),
  domains: ["calm"],
  // R830 (2026-10-09) — played only to a battlefield, so "this battlefield"
  // and "here" are always the one it stands at.
  keywords: ["deploy"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "enemy", awayFromSource: true }] },
      effect: moveUnit("sourceLocation"),
    },
    // R806 — [Shield 2] adds 2 Might while the unit defends, to every friendly
    // unit at the gear's battlefield (R809.2 sums it with any Shield it has).
    passive({ target: "friendlyUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "shield", value: 2 }),
  ],
};

export const invigoratingBloom: CardInstance = {
  id: "invigorating-bloom",
  name: "Invigorating Bloom",
  text: "When you play this, give a friendly unit +3 [M] this turn. Exhaust a friendly [Mighty] unit, Exhaust: Draw 1.",
  type: "gear",
  cost: cost(3),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: modifyMight(3, "thisTurn"),
    },
    // R708 — [Mighty] is Might 5 or more, asked as the cost is chosen (R355.1).
    activated([chosenCost("exhaust", { type: "unit", controller: "friendly", minMight: 5 }), exhaustSelf], draw(1)),
  ],
};

export const ephemeralWard: CardInstance = {
  id: "ephemeral-ward",
  name: "Ephemeral Ward",
  text: "Your units have +2 [M]. When you play a unit, kill this.",
  type: "gear",
  cost: cost(4, 2),
  domains: ["calm"],
  keywords: [],
  abilities: [
    passive({ target: "friendlyUnits" }, { layer: "arithmetic", op: "addMight", amount: 2 }),
    // R185.2.a — a unit token is played too, so it counts.
    { kind: "triggered", trigger: { on: "unitPlayed", subject: "friendly", cardType: "unit" }, effect: { op: "killSelf" } },
  ],
};

export const resplendentRostrum: CardInstance = {
  id: "resplendent-rostrum",
  name: "Resplendent Rostrum",
  text: "Exhaust: Draw 1 and channel 1 rune exhausted. When I become exhausted, give a friendly unit +3 [M] this turn.",
  type: "gear",
  cost: cost(8, 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R430.2 — "channel 1 rune exhausted".
    activated([exhaustSelf], seq(draw(1), channel(1, { exhausted: true }))),
    // R414 — paying its own exhaust cost is becoming exhausted, and so is
    // any other way it goes from ready to exhausted.
    {
      kind: "triggered",
      trigger: whenIBecomeExhausted,
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: modifyMight(3, "thisTurn"),
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const consultTheHeavens: CardInstance = {
  id: "consult-the-heavens",
  name: "Consult the Heavens",
  text: "[Reaction] Give a unit [Shield 2] this turn. [Predict].",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      // R814.2 — a granted Shield value adds to any the unit has. R436.3 —
      // [Predict] is Predict 1.
      ...activated([], seq(grantKeywordFor("shield", "thisTurn", 2), predict(1)), "reaction"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const kiBurst: CardInstance = {
  id: "ki-burst",
  name: "Ki Burst",
  text: "[Action] As an additional cost to play this, exhaust a friendly unit. [Stun] a unit.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["action"],
  abilities: [
    // R356.2.a — mandatory; R414.1.b, an exhausted unit can't pay it.
    additionalCost(chosenCost("exhaust", { type: "unit", controller: "friendly" }), false),
    { ...activated([], stun(0), "action"), targeting: { filters: [{ type: "unit" }] } },
  ],
};

export const lifeFromStone: CardInstance = {
  id: "life-from-stone",
  name: "Life from Stone",
  text: "[Reaction] As an additional cost to play this, exhaust a friendly unit. Draw 1 and channel 1 rune exhausted.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    additionalCost(chosenCost("exhaust", { type: "unit", controller: "friendly" }), false),
    activated([], seq(draw(1), channel(1, { exhausted: true })), "reaction"),
  ],
};

export const battlePreparations: CardInstance = {
  id: "battle-preparations",
  name: "Battle Preparations",
  text: "[Reaction] [Show Off] a gear. Give a unit +2 [M] this turn. If you showed off, ready up to 2 runes.",
  type: "spell",
  cost: cost(2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    // R832 (2026-10-09) — a gear revealed from hand or picked on the board.
    showOff({ type: "gear" }),
    {
      // R832.1.c.1 (2026-10-09) — "If you showed off". R415: readying a
      // ready rune does nothing, so "up to 2" readies the exhausted ones.
      ...activated([], seq(modifyMight(2, "thisTurn"), ifThen(showedOff, readyRunes(2))), "reaction"),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const commandAttack: CardInstance = {
  id: "command-attack",
  name: "Command: Attack",
  text: "Choose one: Move a friendly gear with [Deploy] to a battlefield. / Look at the top 5 cards of your Main Deck. You may reveal a gear from among them and draw it. Recycle the rest.",
  type: "spell",
  cost: cost(1, 1),
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      ...activated([], { op: "moveGear", targetIndex: 0, atTargetIndex: 1 }),
      // R355.3 — the arm is chosen as the spell is played.
      modes: [
        // R830.1.b.2 (2026-10-09) — a [Deploy] gear moved by an effect that
        // says so; R355.4.a, the battlefield it stands at is no destination.
        mode(
          { op: "moveGear", targetIndex: 0, atTargetIndex: 1 },
          { filters: [{ type: "gear", controller: "friendly", withKeyword: "deploy" }, { type: "battlefield", notLocationOf: 0 }] },
        ),
        mode({ op: "lookAtTop", count: 5, keep: 1, optional: true, onlyType: "gear" }),
      ],
    },
  ],
};

export const hunkerDown: CardInstance = {
  id: "hunker-down",
  name: "Hunker Down",
  text: "[Reaction] Ready a friendly unit. It can't move this turn. Draw 1.",
  type: "spell",
  cost: cost(1),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], seq(ready(0), restrictMovement("thisTurn", 0), draw(1)), "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

export const hush: CardInstance = {
  id: "hush",
  name: "Hush",
  text: "[Reaction] Counter a spell with Power cost [A][A] or more.",
  type: "spell",
  cost: cost(1, 2),
  domains: ["calm"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], counterSpell(0), "reaction"),
      // Its Power pips of any Domain, [A] included, as Defy reads them.
      targeting: { filters: [{ type: "spellOnChain", minPower: 2 }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Units.
// ---------------------------------------------------------------------------

export const entrenchedBoar: CardInstance = {
  id: "entrenched-boar",
  name: "Entrenched Boar",
  tags: ["Freljord"],
  text: "You may have me enter ready. If you do, I can't move this turn.",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R369.3, R371.2 — an entry replacement its controller may apply. The
    // choice is one of R355.1's, made as the card is played: it rides in the
    // play's `payOptional` beside an optional additional cost with nothing
    // to pay (mechanic-survey.md). Applied, the unit enters ready and can't
    // move this turn (EntryReplacement `thenCantMove`, enter.ts).
    additionalCost([]),
    { kind: "entryReplacement", ready: true, when: paidAdditionalCost, thenCantMove: true },
  ],
};

export const iridescentAvian: CardInstance = {
  id: "iridescent-avian",
  name: "Iridescent Avian",
  tags: ["Ixtal", "Bird"],
  text: "Exhaust: [Buff] a unit. If it's already buffed, give it +2 [M] this turn instead.",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      // R426.1.b — a unit holds one buff; "already buffed" is asked as the
      // ability resolves.
      ...activated([exhaustSelf], ifThen({ kind: "targetBuffed" }, modifyMight(2, "thisTurn"), buff(0))),
      targeting: { filters: [{ type: "unit" }] },
    },
  ],
};

export const sanctumConservator: CardInstance = {
  id: "sanctum-conservator",
  name: "Sanctum Conservator",
  tags: ["Shurima"],
  text: "When you play a card with Energy cost [7] or more, ready me.",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // The printed Energy cost (R711), whatever was paid for it.
    { kind: "triggered", trigger: { on: "cardPlayed", subject: "friendly", minEnergy: 7 }, effect: { op: "readySelf" } },
  ],
};

export const stoicFerryman: CardInstance = {
  id: "stoic-ferryman",
  name: "Stoic Ferryman",
  tags: ["Bilgewater", "Sentinel"],
  text: "[Shield 3] When you play me to a battlefield, you may move another unit you control here to your base.",
  type: "unit",
  cost: cost(4),
  might: 2,
  shield: 3,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R383.2.a.1 — "to a battlefield" is part of the trigger condition.
      requires: { kind: "enteringAtBattlefield" },
      // R383.3.a — "you may" as the first clause.
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true, excludeSource: true }] },
      // R420 — a move as an effect, to its controller's base.
      effect: moveUnit("base", 0),
    },
  ],
};

export const stormRaptor: CardInstance = {
  id: "storm-raptor",
  name: "Storm Raptor",
  tags: ["Freljord", "Bird"],
  text: "[Deflect] When a stunned enemy unit dies here, draw 1.",
  type: "unit",
  cost: cost(6),
  might: 6,
  domains: ["calm"],
  keywords: ["deflect"],
  abilities: [
    // R323.4 — stunned, and where it stood, noted as it died. R383.2.c.2
    // (2026-10-09): a Raptor dying in the same game action sees nothing.
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "enemy", stunned: true, here: true, cardType: "unit" },
      effect: draw(1),
    },
  ],
};

export const watchfulCurator: CardInstance = {
  id: "watchful-curator",
  name: "Watchful Curator",
  tags: ["Piltover"],
  text: "Your gear have [Deflect].",
  type: "unit",
  cost: cost(3, 1),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R809 — each opponent's spell or ability that chooses one of them pays
    // [A] (R809.1.c); R809.2 sums it with any Deflect the gear already has.
    passive({ target: "friendlyGear" }, { layer: "ability", op: "grantKeyword", keyword: "deflect" }),
  ],
};

export const hearteningSoul: CardInstance = {
  id: "heartening-soul",
  name: "Heartening Soul",
  text: 'When you play me, ready a friendly legend. Friendly legends have "Exhaust: Give a unit +3 [M] this turn."',
  type: "unit",
  cost: cost(7, 1),
  might: 7,
  domains: ["calm"],
  keywords: [],
  abilities: [
    // R355.10.g (2026-10-09) — "Ready a friendly legend" targets the legend.
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      targeting: { filters: [{ type: "legend", controller: "friendly" }] },
      effect: ready(0),
    },
    // R107.4.c — a Legend is a Game Object with rules text; this adds to it
    // while Heartening Soul is on the board (layers.ts `legendGrantsFor`).
    passive(
      { target: "self" },
      {
        layer: "ability",
        op: "grantLegendAbility",
        ability: { ...activated([exhaustSelf], modifyMight(3, "thisTurn")), targeting: { filters: [{ type: "unit" }] } },
      },
    ),
  ],
};

// ---------------------------------------------------------------------------
// Champions.
// ---------------------------------------------------------------------------

export const ahriConfident: CardInstance = {
  id: "ahri-confident",
  name: "Ahri, Confident",
  supertypes: ["champion"],
  tags: ["Ahri", "Ionia"],
  text: "[Disarm] When you reduce the Might of an enemy unit here by 1 or more, give me +1 [M] this turn.",
  type: "unit",
  cost: cost(4, 1),
  might: 4,
  domains: ["calm"],
  // R831 (2026-10-09) — Disarm 1; its attack trigger is derived (layers.ts).
  keywords: ["disarm"],
  abilities: [
    // radiance-rules-update.md — a spell or ability of hers or yours giving a
    // non-zero -[M] (her own [Disarm] among them), or a static passive of an
    // object you control beginning to, reduces the unit's Might.
    {
      kind: "triggered",
      trigger: { on: "mightReduced", subject: "enemy", here: true },
      targetsSource: true,
      effect: modifyMight(1, "thisTurn"),
    },
  ],
};

export const oriannaExquisite: CardInstance = {
  id: "orianna-exquisite",
  name: "Orianna, Exquisite",
  supertypes: ["champion"],
  tags: ["Orianna", "Piltover"],
  text: "[Shield] I don't deal combat damage unless there's a friendly gear here.",
  type: "unit",
  cost: cost(3),
  might: 4,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [
    // R423.1.b's shape: no Might to combat damage, her own Might kept against
    // lethal. A friendly gear here includes an Equipment attached to a unit
    // here (R718), her own among them.
    {
      ...passive({ target: "self" }, { layer: "ability", op: "silenceCombatDamage" }),
      unless: { when: "friendlyHere", cardTypes: ["gear"], atLeast: 1 },
    },
  ],
};

export const rivenBrokenBlade: CardInstance = {
  id: "riven-broken-blade",
  name: "Riven, Broken Blade",
  supertypes: ["champion"],
  tags: ["Riven", "Noxus"],
  text: "When I become exhausted, choose one that hasn't been chosen this turn: [Buff] me. / Spend my buff to [Stun] an enemy unit. / Spend my buff to ready me.",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["calm"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: whenIBecomeExhausted,
      // Only an arm she has not taken this turn, and one that can reach the
      // chain; with none left the ability does nothing (triggers.ts).
      modesOncePerTurn: true,
      effect: onSource(buff(0)),
      modes: [
        // R426 — "[Buff] me".
        mode(onSource(buff(0))),
        // R383.3.b — "Spend my buff to …" is a cost within instructions and
        // not the first part of this effect ("Choose one" is), so it is paid as
        // the ability resolves, not as it finalizes (Radiance FAQ, 2026-10-26,
        // item 8). The enemy unit is still the arm's target. Without a buff by
        // then, nothing happens, and the arm counts as chosen.
        mode({ op: "spendOwnBuffThen", then: stun(0) }, { filters: [{ type: "unit", controller: "enemy" }] }),
        mode({ op: "spendOwnBuffThen", then: { op: "readySelf" } }),
      ],
    },
  ],
};

export const kSanteDauntless: CardInstance = {
  id: "k-sante-dauntless",
  name: "K'Sante, Dauntless",
  supertypes: ["champion"],
  tags: ["K'Sante", "Shurima"],
  text: "[Shield] When I attack or defend, double the [Shield] of a unit you control here this turn.",
  type: "unit",
  cost: cost(4, 1),
  might: 4,
  domains: ["calm"],
  keywords: ["shield"],
  abilities: [
    {
      // R464.2.c / R464.2.e — either designation. "A unit you control here"
      // may be K'Sante himself.
      kind: "triggered",
      trigger: { on: "designated", subject: "self" },
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true }] },
      // R433.1.a (2026-10-09) — doubling adds the value it has now, fixed for
      // the turn; R814.2, as one more Shield instance worth that much.
      effect: { op: "grantKeywordFor", keyword: "shield", duration: "thisTurn", targetIndex: 0, double: true },
    },
  ],
};
