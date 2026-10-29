/** `npm run cards` — what the deck search has to work with. */
import {
  CARD_POOL,
  battlefields,
  eligibleChampions,
  eligibleMain,
  legends,
} from "../cards.js";

const all = [...CARD_POOL.values()];
const byType = new Map<string, number>();
for (const c of all) byType.set(c.type, (byType.get(c.type) ?? 0) + 1);
console.log(`Engine-runnable cards: ${all.length}`, Object.fromEntries(byType));
console.log(`Battlefields: ${battlefields().map((b) => b.name).join(", ")}\n`);

for (const legend of legends()) {
  const main = eligibleMain(legend);
  const champs = eligibleChampions(legend);
  console.log(
    `${legend.name} [${(legend.domains ?? []).join("/")}] tags=${(legend.tags ?? []).join(",")}` +
      `  eligible main=${main.length} (max ${main.length * 3} copies)  champions=${champs.map((c) => c.name).join(", ") || "NONE"}`,
  );
  if (process.argv.includes("-v")) {
    for (const c of main) {
      const cost = `${c.cost.energy}${Object.entries(c.cost.power).map(([d, n]) => ` ${n}${d}`).join("")}${c.cost.anyPower ? ` ${c.cost.anyPower}any` : ""}`;
      console.log(`    ${c.type.padEnd(5)} ${c.id.padEnd(32)} ${cost.padEnd(10)} ${c.might ?? ""} ${(c.domains ?? []).join("/")}`);
    }
  }
}
