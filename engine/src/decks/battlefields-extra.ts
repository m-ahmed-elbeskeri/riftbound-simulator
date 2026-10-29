/**
 * Battlefields that published Yasuo lists use and no built-in deck did.
 * Registered in `collection.ts`; `tests/battlefields-extra.test.ts` fires
 * every ability here and records it in the ledger.
 */
import { channel, moveUnit, passive } from "../builders.js";
import { FREE } from "../cost.js";
import type { CardInstance } from "../state.js";

export const startippedPeak: CardInstance = {
  id: "startipped-peak",
  name: "Startipped Peak",
  text: "When you hold here, you may channel 1 rune exhausted.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      // R471.2 — a Hold ability triggers at the battlefield that scored.
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      optional: true,
      effect: channel(1, { exhausted: true }),
    },
  ],
};

export const hallOfLegends: CardInstance = {
  id: "hall-of-legends",
  name: "Hall of Legends",
  text: "When you conquer here, you may pay [1] to ready your legend.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      optional: true,
      costs: [{ kind: "pay", cost: { energy: 1, power: {}, anyPower: 0 } }],
      effect: { op: "setLegend", who: "you", exhausted: false },
    },
  ],
};

export const amateurRecital: CardInstance = {
  id: "amateur-recital",
  name: "Amateur Recital",
  text: "When you hold here, you may move a unit at a battlefield to its base.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "hold" },
      optional: true,
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
      effect: moveUnit("base", 0),
    },
  ],
};

export const forbiddingWaste: CardInstance = {
  id: "forbidding-waste",
  name: "Forbidding Waste",
  text: "While a unit here is defending alone, it has -2 [M].",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  // Any player's unit (it names no side), read as Vilemaw's Lair's "units here".
  abilities: [passive({ target: "allUnits", here: true }, { layer: "arithmetic", op: "addMight", amount: -2 }, { when: "defendingAlone" })],
};

export const bandleTree: CardInstance = {
  id: "bandle-tree",
  name: "Bandle Tree",
  text: "You may hide an additional card here.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  // The engine holds one face-down card per battlefield, so the extra hide is
  // not built (mechanic-survey.md).
  abilities: [],
};
