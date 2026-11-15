/**
 * The cards the Irelia, Blade Dancer list needs that nothing else provided.
 * The list itself is `decks/proper/irelia.json`. Like the rest of the
 * collection these live in `collection.ts`; `tests/irelia.test.ts` fires
 * every ability here and records it in the ledger
 * (`tests/collection-abilities.ts`).
 *
 * The list's three Stellacorn Herder and two Zhonya's Hourglass were banned
 * on 23 Nov 2026 (Radiance Ban List Updates). By `python/rift/bans.py`'s
 * repair rule their five slots came from the list's own sideboard: an
 * Adaptatron, a Ravenbloom Prefect, a Switcheroo, a second Not So Fast and
 * a second Vex, Apathetic.
 */
import { FREE } from "../cost.js";
import { createToken, draw } from "../builders.js";
import type { CardInstance } from "../state.js";

export const pykeReturned: CardInstance = {
  id: "pyke-returned",
  name: "Pyke, Returned",
  supertypes: ["champion"],
  tags: ["Pyke", "Bilgewater"],
  text: "[Hidden] [Backline] Once each turn, when an enemy unit dies while I'm at a battlefield, play a Gold gear token exhausted.",
  type: "unit",
  cost: { energy: 3, power: {}, anyPower: 0 },
  might: 3,
  domains: ["chaos"],
  keywords: ["hidden", "backline"],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "enemy" },
      oncePerTurn: true,
      requires: { kind: "sourceAtBattlefield" },
      effect: createToken("gold"),
    },
  ],
};

export const sunkenTemple: CardInstance = {
  id: "sunken-temple",
  name: "Sunken Temple",
  text: "When you conquer here with one or more [Mighty] units, you may pay [1] to draw 1.",
  type: "battlefield",
  cost: FREE,
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "battlefieldScored", subject: "here", method: "conquer" },
      requires: { kind: "friendlyMightyAtEvent" },
      optional: true,
      costs: [{ kind: "pay", cost: { energy: 1, power: {}, anyPower: 0 } }],
      effect: draw(1),
    },
  ],
};
