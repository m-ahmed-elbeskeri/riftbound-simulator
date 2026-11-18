/**
 * The oracle's answers for Ezreal, Prodigy's "[1] or [A] less" as a choice (`discountPower`): `fixture.json` beside
 * this file, read by `discount_choice.rs`. The boards of `engine/tests/discount-choice.test.ts`. From the repository
 * root:
 *
 *   npx tsx riftbound-rs/crates/rb-engine/tests/discount/gen-fixture.ts
 */
import { writeFileSync } from "node:fs";
import { applyAction } from "../../../../../engine/src/actions.js";
import { totalCostOf } from "../../../../../engine/src/costing.js";
import { ezrealProdigy } from "../../../../../engine/src/decks/kennen.js";
import { bellowsBreath } from "../../../../../engine/src/decks/mind-sfd.js";
import { legalActions } from "../../../../../engine/src/legal.js";
import type { GameState } from "../../../../../engine/src/state.js";
import { makeState, pool, unit } from "../../../../../engine/tests/fixtures.js";

function board(withEzreal: boolean): GameState {
  return makeState({
    p1: { hand: ["breath"], runePool: pool({ energy: 6, power: { mind: 4 } }), mainDeck: ["d1"] },
    p2: { mainDeck: ["e1"] },
    cards: [{ ...bellowsBreath, id: "breath" }, { ...ezrealProdigy, id: "ezreal" }, unit("foe", { might: 3 }), unit("d1"), unit("e1")],
    permanents: [...(withEzreal ? [{ cardId: "ezreal", controller: "p1" as const }] : []), { cardId: "foe", controller: "p2" as const }],
  });
}

const cases = [
  ["with Ezreal", board(true)],
  ["without Ezreal", board(false)],
].map(([name, s]) => {
  const state = s as GameState;
  const legal = legalActions(state, "p1").filter((a) => a.type === "playSpell");
  const chosen = legal.find((a) => a.type === "playSpell" && a.discountPower === true);
  const forced = applyAction(state, { type: "playSpell", playerId: "p1", cardId: "breath", targets: [], payRepeats: [0], discountPower: true });
  const played = chosen === undefined ? undefined : applyAction(state, chosen);
  return {
    name,
    state,
    legal,
    energyOff: totalCostOf(state, "p1", "breath", { payRepeats: [0] }),
    powerOff: totalCostOf(state, "p1", "breath", { payRepeats: [0], discountPower: true }),
    forcedOk: forced.ok,
    chosen: chosen ?? null,
    poolAfter: played !== undefined && played.ok ? played.state.players.p1!.runePool : null,
  };
});
writeFileSync(new URL("./fixture.json", import.meta.url), JSON.stringify(cases) + "\n");
console.log(cases.map((c) => `${c.name}: ${c.legal.length} casts, ${c.legal.filter((a) => a.type === "playSpell" && a.discountPower === true).length} taking the Power, forced ${c.forcedOk}`).join("\n"));
