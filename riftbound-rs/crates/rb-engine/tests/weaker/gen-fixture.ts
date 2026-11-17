/**
 * The oracle's answers for "with less Might than me" (Vilemaw, Alpha Wildclaw): `fixture.json` beside this file,
 * read by `weaker_than_source.rs`. The same boards as `engine/tests/weaker-than-source.test.ts`. From the repository
 * root:
 *
 *   npx tsx riftbound-rs/crates/rb-engine/tests/weaker/gen-fixture.ts
 */
import { writeFileSync } from "node:fs";
import { alphaWildclaw } from "../../../../../engine/src/decks/calm-unl.js";
import { vilemaw } from "../../../../../engine/src/decks/vex.js";
import { characteristicsOf } from "../../../../../engine/src/layers.js";
import type { GameState } from "../../../../../engine/src/state.js";
import { makeState, unit } from "../../../../../engine/tests/fixtures.js";

const NORTH = { kind: "battlefield" as const, id: "bf-north" };

function board(source: typeof vilemaw, sourceOwner: "p1" | "p2", subjectMight: number, buff: number): GameState {
  const state = makeState({
    cards: [{ ...source, id: "src" }, unit("subject", { name: "Subject", might: subjectMight })],
    permanents: [
      { cardId: "src", controller: sourceOwner, location: NORTH },
      { cardId: "subject", controller: "p1", location: NORTH },
    ],
    battlefields: ["bf-north"],
  });
  if (buff === 0) return state;
  return { ...state, modifiers: [{ id: "buff", targetId: "subject", modification: { layer: "arithmetic", op: "addMight", amount: buff }, duration: "thisTurn" }] };
}

const cases = [
  ["vilemaw 6", board(vilemaw, "p2", 6, 0)],
  ["vilemaw 6+6", board(vilemaw, "p2", 6, 6)],
  ["vilemaw 6+2", board(vilemaw, "p2", 6, 2)],
  ["vilemaw 9-2", board(vilemaw, "p2", 9, -2)],
  ["wildclaw 2", board(alphaWildclaw, "p1", 2, 0)],
  ["wildclaw 2+5", board(alphaWildclaw, "p1", 2, 5)],
  ["wildclaw 9-3", board(alphaWildclaw, "p1", 9, -3)],
].map(([name, state]) => {
  const c = characteristicsOf(state as GameState, "subject");
  return { name, state, might: c.might, silenced: c.silenced, shielded: c.restrictions.some((r) => r.what === "beChosen") };
});
writeFileSync(new URL("./fixture.json", import.meta.url), JSON.stringify(cases) + "\n");
console.log(cases.map((c) => `${c.name}: might ${c.might}, silenced ${c.silenced}, shielded ${c.shielded}`).join("\n"));
