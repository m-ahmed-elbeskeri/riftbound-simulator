/**
 * `npx tsx sim/cli/export-sim-data.ts`: what `rb-sim` needs from the simulator
 * besides `port/cards.json`, written to
 * `riftbound-rs/crates/rb-sim/data/sim-data.json`:
 *
 * - `poolOrder`: every card id in `CARD_POOL`'s order under Node. `cards.json`
 *   sorts by id so the export is the same under vitest; anything that draws
 *   from the pool in order (`randomDeck`) has to use this order instead
 *   (port/CARDS.md). Run this with tsx, never from a vitest test: vitest's
 *   module loader lists namespaces in declaration order.
 * - `properDecks`: the proper decks as `DeckSpec`s, key order kept (it decides
 *   the shuffle). Three of the four are built-in lists, not files.
 *
 * Run it after adding or changing a card, with export-cards.ts.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CARD_POOL } from "../cards.js";
import { PROPER_DECKS, resolveDeck } from "../logs.js";

const out = fileURLToPath(new URL("../../riftbound-rs/crates/rb-sim/data/sim-data.json", import.meta.url));
const properDecks = Object.fromEntries(PROPER_DECKS.map((alias) => [alias, resolveDeck(alias)]));
const data = { format: "rb-sim-data/1", poolOrder: [...CARD_POOL.keys()], properDecks };
writeFileSync(out, `${JSON.stringify(data, null, 1)}\n`);
console.log(`${out}: ${data.poolOrder.length} cards, decks ${Object.keys(properDecks).join(", ")}`);
