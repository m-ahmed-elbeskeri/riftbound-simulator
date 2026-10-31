/**
 * `npx tsx sim/cli/import-decklists.ts <source file>... [--out decks/tournament]`
 *
 * Writes `<event-slug>-<place>-<legend>.json` for every list in the source files
 * (`decks/tournament/sources/`; format in `decks/tournament/README.md`), then
 * prints what it could not read and what is not legal. Run `rb-deck-pool` after it.
 *
 * Running it again rewrites the same files. A list that cannot be read in full is
 * not written: nothing is made up to complete it.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./args.js";
import { TIER_FOLDER, cardIndex, convert, fileStem, parseSource } from "../decklists.js";

const args = parseArgs();
const flagged = new Set(Object.values(args));
const files = process.argv.slice(2).filter((a) => !a.startsWith("--") && !flagged.has(a));
const out = args.out ?? "decks/tournament";
if (files.length === 0) {
  console.error("usage: import-decklists <source file>... [--out decks/tournament]");
  process.exit(1);
}

const index = cardIndex();
const taken = new Set<string>();
let written = 0;
const skipped: string[] = [];
const illegal: string[] = [];
for (const file of files) {
  for (const event of parseSource(readFileSync(file, "utf8"))) {
    for (const list of event.lists) {
      const label = `${event.slug} ${list.placing} ${list.player}`;
      const { deck, skipped: why, errors } = convert(event, list, index);
      if (deck === undefined) {
        skipped.push(`${label}: ${why}`);
        continue;
      }
      if (errors.length > 0) illegal.push(`${label}: ${errors.join(", ")}`);
      const folder = join(out, TIER_FOLDER[event.tier]);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${fileStem(event, list, deck.legend, taken)}.json`), JSON.stringify(deck, null, 2) + "\n");
      written += 1;
    }
  }
}

console.log(`written: ${written}`);
console.log(`skipped, not readable in full: ${skipped.length}`);
for (const line of skipped) console.log(`  ${line}`);
console.log(`illegal, written so rb-deck-pool reports them: ${illegal.length}`);
for (const line of illegal) console.log(`  ${line}`);
