/**
 * Collection cards: neutral-rad. Battlefields and the colourless champion from Radiance (RAD). See
 * runs/card-todo/neutral-rad.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; `tests/neutral-rad.test.ts`
 * fires every ability here and records it in the ledger
 * (`tests/ledger/neutral-rad.ts`).
 *
 * R190.6.d — "you" on a battlefield is its controller, and with no controller
 * the instructions that need one are ignored. The battlefields here that speak
 * of "each player" and "they" (Black Market, Black Rose Sanctum, Hunters'
 * Circle, Rakelstake) name the player who acts, so they work uncontrolled too
 * (R190.6.b, R190.6.c) and carry `uncontrolled` or `anyPlayer` for it.
 */
import {
  activated,
  channel,
  costAura,
  createToken,
  discard,
  draw,
  grantKeywordFor,
  passive,
  predict,
  scorePoint,
  seq,
} from "../builders.js";
import { FREE } from "../cost.js";
import type { CardInstance, Cost } from "../state.js";

export type { CardInstance };

const anyPower = (amount: number): Cost => ({ energy: 0, power: {}, anyPower: amount });

/** Every battlefield is a free, keywordless card; only its rules text differs. */
function battlefield(id: string, name: string, text: string, abilities: CardInstance["abilities"]): CardInstance {
  return { id, name, text, type: "battlefield", cost: FREE, keywords: [], abilities };
}

const hold = { on: "battlefieldScored", subject: "here", method: "hold" } as const;
const conquer = { on: "battlefieldScored", subject: "here", method: "conquer" } as const;

// ---------------------------------------------------------------------------
// Battlefields.
// ---------------------------------------------------------------------------

export const bandleScoutsAcademy = battlefield(
  "bandle-scouts-academy",
  "Bandle Scouts' Academy",
  "When you hide a card here, play a Gold gear token exhausted. (It has \"[Reaction][>] Kill this, [E]: [Add] [A].\")",
  [
    {
      kind: "triggered",
      // R421 — the Hide action, kept off the chain (R811.1.c.2): its
      // `cardHidden` event at this battlefield is the moment. Only the
      // battlefield's controller can hide here (R107.3.c), so "you" is them.
      trigger: { on: "cardHidden", subject: "friendly", here: true },
      // R187.5's Gold; `createToken` makes a gear token exhausted unless told
      // otherwise, which is what "exhausted" asks for.
      effect: createToken("gold", 1),
    },
  ],
);

export const blackMarket = battlefield(
  "black-market",
  "Black Market",
  "[A][A]: Draw 1. Each player may use this ability once on their turn (even if they don't control this battlefield).",
  [
    {
      // R381 — an activated ability with no [Action] or [Reaction] is used on
      // its controller's turn, in an Open State: "on their turn". The tally
      // `usesPerTurn` keeps is cleared as each turn opens, and only the turn
      // player can use it in a turn, so "once on their turn" is once each.
      ...activated([{ kind: "pay", cost: anyPower(2) }], draw(1)),
      usesPerTurn: 1,
      // "even if they don't control this battlefield": whoever activates it
      // controls the ability and draws (R190.6.c).
      anyPlayer: true,
    },
  ],
);

export const blackRoseSanctum = battlefield(
  "black-rose-sanctum",
  "Black Rose Sanctum",
  "For each player, the first time each turn a non-token unit they control dies here, they play a 1 [M] Recruit unit token to their base.",
  [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "any", here: true, cardType: "unit", nonToken: true },
      // R190.6.c — "they" is the player whose unit died, who controls the
      // ability and plays the token, with nobody in control of this too.
      uncontrolled: true,
      controllerIsEventPlayer: true,
      // R383.3.e — "the first time each turn", counted for each player; each
      // death is asked on its own, so two players losing units together in
      // one combat each get theirs.
      oncePerTurn: true,
      eachEvent: true,
      // R187.1's Recruit, to the base the text names.
      effect: createToken("recruit", 1, { to: "base" }),
    },
  ],
);

export const cosmicVista = battlefield(
  "cosmic-vista",
  "Cosmic Vista",
  "When you hold here, if your Rune Deck is empty, you score 1 point.",
  [
    {
      kind: "triggered",
      trigger: hold,
      // R383.2.a.1 — the "if" straight after the condition is part of it.
      requires: { kind: "runeDeckEmpty" },
      effect: scorePoint(1),
    },
  ],
);

export const durandMemorial = battlefield(
  "durand-memorial",
  "Durand Memorial",
  "When you defend here, choose a unit you control here. Give it [Tank] this combat. (It must be assigned combat damage first.)",
  [
    {
      kind: "triggered",
      // R464.2.e — the defender designation at this battlefield; one trigger
      // for the batch, however many units defend.
      trigger: { on: "designated", subject: "friendly", designation: "defender", here: true },
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true }] },
      // R815 — [Tank]: assigned combat damage first (R465.2.c.2).
      effect: grantKeywordFor("tank", "thisCombat"),
    },
  ],
);

export const firelightsHideout = battlefield(
  "firelights-hideout",
  "Firelights' Hideout",
  "When you conquer here, the next unit you play this turn has [Accelerate]. (You may pay [1] and a Power of its Domain as an additional cost to have it enter ready.)",
  [
    {
      kind: "triggered",
      trigger: conquer,
      // R805 — [Accelerate] on whichever unit its controller plays next this
      // turn, from any zone; a unit token played next takes it too (R185.2.a).
      effect: { op: "nextUnitKeyword", keyword: "accelerate" },
    },
  ],
);

export const huntersCircle = battlefield(
  "hunters-circle",
  "Hunters' Circle",
  "For each player, the first unit or gear they play here on their turn costs [1] less.",
  [
    // R356.4 — a discount swept off the board as the card is priced. "For
    // each player ... they": no side named, so it applies uncontrolled too
    // (R190.6.b). "Here": a unit played to this battlefield, or a gear with
    // [Deploy] (R830.1.b); "on their turn": the player's own turn.
    costAura({
      affects: "any",
      match: { type: "unit", orType: "gear", firstHereOnOwnTurn: true },
      reduce: { energy: 1 },
      uncontrolled: true,
    }),
  ],
);

export const packedAmphitheater = battlefield(
  "packed-amphitheater",
  "Packed Amphitheater",
  "Champion units here have +1 [M].",
  // R133.7 — Champion is a supertype; every champion unit here, either side.
  [passive({ target: "allUnits", here: true, champion: true }, { layer: "arithmetic", op: "addMight", amount: 1 })],
);

export const rakelstake = battlefield(
  "rakelstake",
  "Rakelstake",
  "For each player, the first time they play a unit or gear here each turn, they [Predict]. (They look at the top card of their Main Deck. They may recycle it.)",
  [
    {
      kind: "triggered",
      // `unitPlayed` reports gear as well as units (R383.4.a.4), and a token
      // played here too (R185.2.a: "play a ... token" is a play).
      trigger: { on: "unitPlayed", subject: "any", here: true },
      uncontrolled: true,
      // R190.6.c — "they" predict: whoever played it.
      controllerIsEventPlayer: true,
      // R383.3.e — "the first time ... each turn", per player.
      oncePerTurn: true,
      // R436 — Predict.
      effect: predict(1),
    },
  ],
);

export const ruinedMonastery = battlefield(
  "ruined-monastery",
  "Ruined Monastery",
  "When you conquer here, you may discard 1 and channel 1 rune exhausted.",
  [
    {
      kind: "triggered",
      trigger: conquer,
      // R383.3.a — the "you may" opens the effect, so it is decided as the
      // trigger finalizes. "Discard 1 and channel" joins two instructions
      // with "and": neither is a cost "to" the other (R383.3.b), so both are
      // performed on resolution, each as far as it can be (R055).
      optional: true,
      effect: seq(discard(1), channel(1, { exhausted: true })),
    },
  ],
);

// ---------------------------------------------------------------------------
// The colourless champion.
// ---------------------------------------------------------------------------

export const neekoBlendingIn: CardInstance = {
  id: "neeko-blending-in",
  name: "Neeko, Blending In",
  type: "unit",
  supertypes: ["champion"],
  // R103.2.b.5 (2026-10-09) — no Domain: it goes in a deck of any Domain
  // Identity. Its one Power pip is of any Domain.
  cost: { energy: 6, power: {}, anyPower: 1 },
  might: 4,
  tags: ["Neeko", "Ixtal"],
  keywords: [],
  // R103.1 (2026-10-09) — "If Neeko is in your deck, choose up to 3 different
  // legends in addition to your starting legend." A deckbuilding choice
  // (`Deck.extraLegends`), one list shared by every copy in the deck
  // (radiance-rules-update.md); a deck that chose none is legal, and then
  // Neeko has none to add.
  legendChoices: 3,
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "self" },
      // R107.4.d.1 / R440.3.b / R440.3.c (2026-10-09) — one of the deck's
      // chosen legends, not already in a Legend Zone, is created in this
      // player's Legend Zone, ready (R174.2.b, 2026-10-09), for as long as Neeko is on
      // the board. With none left to choose, nothing happens.
      effect: { op: "addChosenLegend" },
    },
  ],
  text: "(Neutral cards can go in decks of any Domain.)\nIf Neeko is in your deck, choose up to 3 different legends in addition to your starting legend. (Different means none match names.)\nWhen you play me, choose one of those legends and add it to your Legend Zone while I'm on the board.",
};
