/**
 * Creates the empty Radiance group files and registers them: a deck file and a
 * ledger per group, imported by collection.ts and collection-abilities.ts.
 * Safe to run twice; it skips anything already there.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const GROUPS = {
  "fury-rad": "Fury cards",
  "calm-rad": "Calm cards",
  "mind-rad": "Mind cards",
  "body-rad": "Body cards",
  "chaos-rad": "Chaos cards",
  "order-rad": "Order cards",
  "multi-rad": "The nine Legends and their signature cards",
  "neutral-rad": "Battlefields and the colourless champion",
};

const collection = path.join(root, "engine/src/decks/collection.ts");
const ledgers = path.join(root, "engine/tests/collection-abilities.ts");
let col = fs.readFileSync(collection, "utf8");
let led = fs.readFileSync(ledgers, "utf8");

for (const [group, what] of Object.entries(GROUPS)) {
  const ident = "g_" + group.replace(/-/g, "_");
  const deck = path.join(root, `engine/src/decks/${group}.ts`);
  if (!fs.existsSync(deck)) {
    fs.writeFileSync(deck, `/**
 * Collection cards: ${group}. ${what} from Radiance (RAD). See
 * runs/card-todo/${group}.json for the card list and
 * runs/card-todo/BRIEF-RAD.md for how this file is built; \`tests/${group}.test.ts\`
 * fires every ability here and records it in the ledger
 * (\`tests/ledger/${group}.ts\`).
 */
import type { CardInstance } from "../state.js";

export type { CardInstance };
`);
  }
  const ledger = path.join(root, `engine/tests/ledger/${group}.ts`);
  if (!fs.existsSync(ledger)) {
    fs.writeFileSync(ledger, `/** Abilities \`tests/${group}.test.ts\` fires, in coverage.test.ts's Name#index form. */
export const LEDGER: readonly string[] = [];
`);
  }
  if (!col.includes(`./${group}.js`)) {
    col = col.replace('import * as calmSfd from "./calm-sfd.js";', `import * as ${ident} from "./${group}.js";\nimport * as calmSfd from "./calm-sfd.js";`);
    col = col.replace(/(export const COLLECTION: readonly CardInstance\[\] = \[[^\n]*)\];/, `$1, ...cardsOf(${ident})];`);
  }
  if (!led.includes(`./ledger/${group}.js`)) {
    led = led.replace("\n/**\n * The collection's ledger", `import { LEDGER as ${ident} } from "./ledger/${group}.js";\n\n/**\n * The collection's ledger`);
    led = led.replace(/\n};\s*$/, `\n  "${group}": ${ident},\n};\n`);
  }
}
// The imports were added one blank line too many between each; tidy to a single block.
led = led.replace(/(import \{ LEDGER as g_[a-z_]+ \} from "[^"]+";)\n\n(?=import)/g, "$1\n");
fs.writeFileSync(collection, col);
fs.writeFileSync(ledgers, led);
console.log("scaffolded", Object.keys(GROUPS).join(", "));
