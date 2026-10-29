import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_CARDS } from "./all-cards.js";

/**
 * Tags are printed on the card (R185.2.c for tokens, the type line for cards)
 * and are what "your Dragons", "a Noxus unit" and a Legend's champion link
 * read. A card's alternate-art and showcase printings often drop the region
 * tag from the data, so the card's tags are the union across its printings.
 */

interface Printed {
  name: string;
  publicCode?: string;
  tags?: { tags?: string[] };
}
const printed = JSON.parse(readFileSync(new URL("../reference/riftbound-cards-full.json", import.meta.url), "utf8")) as Printed[];
const byName = new Map<string, Printed[]>();
for (const card of printed) {
  // The starter-deck legends are listed as "Dark Child - Starter".
  const name = card.name.replace(/ - Starter$/, "");
  byName.set(name, [...(byName.get(name) ?? []), card]);
}

/**
 * Tags in the data that are not on the card. Each needs its reason.
 */
const DATA_ERRORS: Record<string, string[]> = {
  // OGN-235/298 lists "Vi" on Karma: another champion's tag, on one printing
  // only (SFD-237 has "Karma"). A data-entry slip, not a printed tag.
  "Karma, Channeler": ["Vi"],
};

describe("card tags against the card data", () => {
  const authored = ALL_CARDS.filter((card) => card.isToken !== true && byName.has(card.name));

  it("covers the pool", () => {
    expect(authored.length).toBeGreaterThanOrEqual(800);
    // What the data does not list at all: nothing to hold these to.
    const unlisted = ALL_CARDS.filter((card) => card.isToken !== true && !byName.has(card.name)).map((card) => card.name);
    expect(unlisted).toEqual([]);
  });

  it("every card carries the union of the tags on its printings, and no others", () => {
    const wrong: string[] = [];
    for (const card of authored) {
      const skip = DATA_ERRORS[card.name] ?? [];
      const want = [...new Set(byName.get(card.name)!.flatMap((p) => p.tags?.tags ?? []))].filter((tag) => !skip.includes(tag)).sort();
      const have = [...(card.tags ?? [])].sort();
      if (JSON.stringify(want) !== JSON.stringify(have)) {
        wrong.push(`${card.name} (${card.id}): authored [${have.join(", ")}], printed [${want.join(", ")}]`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("the exception list names only real cards and tags the data really has", () => {
    for (const [name, tags] of Object.entries(DATA_ERRORS)) {
      const all = (byName.get(name) ?? []).flatMap((p) => p.tags?.tags ?? []);
      for (const tag of tags) expect(all, `${name}: ${tag}`).toContain(tag);
      expect(ALL_CARDS.some((card) => card.name === name), name).toBe(true);
    }
  });
});
