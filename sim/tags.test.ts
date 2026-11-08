import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RIFTBOUND_TAGS } from "../engine/src/tags.js";

/**
 * R763's list, `engine/src/tags.ts`, is every tag on a card or token in Riftbound. Checked against the card
 * export (`port/cards.json`, which `port-data.test.ts` keeps current), so a new card's tag cannot be left
 * out of what The List may name. The Rust port's copy is checked against the same file
 * (`rb-engine/src/tags.rs`).
 */
describe("RIFTBOUND_TAGS", () => {
  it("is every tag in the card export, sorted", () => {
    const exported = JSON.parse(readFileSync(new URL("../port/cards.json", import.meta.url), "utf8")) as Record<string, unknown>;
    const tags = new Set<string>();
    for (const key of ["cards", "runes", "tokens", "battlefieldTokens"]) {
      const value = exported[key];
      const cards = Array.isArray(value) ? value : value !== null && typeof value === "object" ? Object.values(value) : [];
      for (const card of cards as { tags?: string[] }[]) for (const tag of card.tags ?? []) tags.add(tag);
    }
    expect([...RIFTBOUND_TAGS]).toEqual([...tags].sort());
  });
});
