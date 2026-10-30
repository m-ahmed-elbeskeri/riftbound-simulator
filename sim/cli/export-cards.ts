/**
 * `npx tsx sim/cli/export-cards.ts [out=port/cards.json]`
 *
 * Writes the card pool as data for the Rust port (`sim/referee/cards-export.ts`
 * says what is in it). Run it after adding or changing a card, then
 * `cargo test` in `riftbound-rs/`.
 */
import { writeFileSync } from "node:fs";
import { CARDS_FILE, cardsExport } from "../referee/cards-export.js";
import { oracleId } from "../referee/cli-common.js";

const out = process.argv[2] ?? CARDS_FILE;
const { text, summary } = cardsExport(oracleId() ?? null);
writeFileSync(out, text);
console.log(`${out}: ${summary}`);
